// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { appClient } from "../../buzz-mcp/app-client";
import { callSessionTool } from "../../buzz-mcp/session-tools";
import type { AgentBinding } from "./agent-binding";
import type { AgentReads, MemoryListing } from "./reads";
import { readyAgentReads, readyOwnerReads } from "./reads";
import { setup } from "./service-setup";
import type { AgentsService } from "./service";
import { bot, channel, fakeRelay, sibling, viewer } from "./service-testing";
import { flatChannel, soloChat } from "./solo-chat";
import type { RelayData } from "../relay/service";

const origin = "https://relay.example.test";
const agents = [bot, sibling].map((pubkey, index) => ({
  pubkey,
  relay: "wss://relay.example.test",
  owner: viewer,
  type: "example/echo",
  name: `Agent ${index}`,
  deleted: false,
}));
const connectionOf = (service: AgentsService, pubkey: string) =>
  (
    service as unknown as {
      connectionOf(agent: object): AgentBinding | undefined;
    }
  ).connectionOf({ ...agents[0], pubkey, key: pubkey });
const listing = (body: string): MemoryListing => ({
  entries: [{ slug: "core", body, createdAt: 1 }],
  partial: false,
});
/** A session signed in as the agent `pubkey` itself. */
function own(pubkey: string) {
  const fake = fakeRelay(origin);
  fake.signIn(pubkey);
  const { session, scope } = fake.relay.snapshot();
  return {
    session,
    scope: scope ?? "",
    relay: fake.relay,
    origin,
    recover: fake.recover,
  };
}

it("shares the owner's community session between its agents on the desktop", async () => {
  const { service } = await setup({
    identities: agents.map((a) => ({ ...a })),
  });
  await vi.waitFor(() => expect(service.snapshot().running).toHaveLength(2));
  const first = connectionOf(service, bot);
  const second = connectionOf(service, sibling);
  expect(first).toBeDefined();
  expect(connectionOf(service, bot)).toBe(first);
  expect(second?.session).toBe(first?.session);
  expect(second?.community).toBe(first?.community);
  expect(first).toMatchObject({ owner: viewer, viewer });
  expect(service.relay(bot)).toBe(service.relay(sibling));
});

it("gives two agents of one community their own connections and reads", async () => {
  const { service } = await setup({
    identities: agents.map((a) => ({ ...a })),
  });
  await vi.waitFor(() => expect(service.snapshot().running).toHaveLength(2));
  const mine = own(bot);
  const theirs = own(sibling);
  const memory = vi.fn(async () => listing("mine"));
  const stopMine = service.connectAgent(
    { key: bot, owner: viewer, pubkey: bot },
    { ...mine, memoryListing: memory },
  );
  service.connectAgent(
    { key: sibling, owner: viewer, pubkey: sibling },
    { ...theirs, memoryListing: async () => listing("theirs") },
  );
  expect(service.snapshot().running).toHaveLength(2);
  expect(service.relay(bot)).toBe(mine.relay);
  expect(service.relay(sibling)).toBe(theirs.relay);
  expect(connectionOf(service, bot)).toMatchObject({
    owner: viewer,
    viewer: bot,
  });
  expect(connectionOf(service, bot)?.session).not.toBe(
    connectionOf(service, sibling)?.session,
  );
  expect(service.conversationReads(bot)?.connection).toBe(mine.session);
  // Its core memory is read through the listing it was given, not the owner's.
  await expect(service.core(bot)).resolves.toBe("mine");
  await expect(service.core(sibling)).resolves.toBe("theirs");
  expect(memory).toHaveBeenCalled();
  // Disconnecting one stops only that one.
  stopMine();
  expect(service.snapshot().running.map((agent) => agent.pubkey)).toEqual([
    sibling,
  ]);
});

it("reads a session signed in as the agent itself", async () => {
  const { relay, session } = own(bot);
  const agent = {
    relay: "wss://relay.example.test",
    owner: viewer,
    pubkey: bot,
  };
  const signal = new AbortController().signal;
  const reads: AgentReads = await readyAgentReads(relay, agent, signal);
  expect(reads.connection).toBe(session);
  // The owner's reads still answer only for the owner's own session.
  await expect(
    readyOwnerReads(relay, agent, AbortSignal.timeout(50)),
  ).rejects.toThrow();
  const solo = {
    snapshot: () => ({
      status: "ready",
      viewer: bot,
      session: {
        channels: {
          list: () => ({
            status: "ready",
            channels: [{ id: "chat", channelType: "solo" }],
          }),
        },
      },
    }),
  } as unknown as RelayData;
  await expect(soloChat(() => solo, viewer, "chat", signal, bot)).resolves.toBe(
    true,
  );
  await expect(soloChat(() => solo, viewer, "chat", signal)).resolves.toBe(
    false,
  );
  expect(flatChannel(solo, agent, "chat")).toBe(true);
  expect(
    flatChannel(solo, { ...agent, pubkey: sibling }, "chat"),
  ).toBeUndefined();
});

it("keeps a tool operation through a reconnect inside the agent's own session", async () => {
  const f = await setup({
    identities: agents.slice(0, 1).map((a) => ({ ...a })),
  });
  await vi.waitFor(() => expect(f.service.snapshot().running).toHaveLength(1));
  const mine = own(bot);
  f.service.connectAgent({ key: bot, owner: viewer, pubkey: bot }, mine);
  const handle = f.plugin.agents.handle(bot);
  if (!handle) throw new Error("Expected running agent");
  const provider = f.plugin.agents.createToolOperation("proposal");
  const consumer = f.ctx
    .extend({ pluginOwner: { id: "consumer", revision: "one" } })
    .plugin(() => {});
  await consumer.await();
  const controller = new AbortController();
  const client = appClient(handle, {
    nativeCall: () => {},
    signal: controller.signal,
    callSignal: controller.signal,
    read: vi.fn(),
    memories: async () => ({ entries: [], partial: false }),
  });
  let entered = () => {};
  const inside = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  consumer.ctx.agents.addTool({
    name: "consumer_propose",
    description: "Propose a question.",
    inputSchema: { type: "object" },
    operation: provider.operation,
    async call(_client, _context, args, proof) {
      if (!proof) throw new Error("Expected operation proof");
      const authority = provider.resolve(proof, args);
      entered();
      await released;
      authority.check();
      return "accepted";
    },
  });
  const call = callSessionTool(
    client,
    { channel },
    "consumer_propose",
    { question: "Question" },
    f.service.tools(),
  );
  await inside;
  // As a token redial does: the socket drops and comes back, same session.
  mine.recover();
  release();
  await expect(call).resolves.toBe("accepted");
});
