import { finalizeEvent, generateSecretKey } from "nostr-tools";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { appClient } from "../../buzz-mcp/app-client";
import type { BuzzClient, Context } from "../../buzz-mcp/client";
import { callSessionTool } from "../../buzz-mcp/session-tools";
import { bundledOwner, issuedOwner } from "../../plugins/provenance";
import { threadReference } from "../relay/thread-reference";
import type { RelayEvent } from "../relay/events";
import type { AgentConfigStore, Subject } from "./agent-config";
import type { MessageDeliveryRow } from "./message-delivery";
import * as messageStorage from "./message-delivery-storage";
import {
  agentRestartControls,
  type AgentsService,
  connectAgent,
} from "./service";
import { loadAgentStorage } from "./state";
import type { AgentIdentity } from "./native";
import { echo, setup } from "./service-setup";
import {
  bot,
  channel,
  type fakeNative,
  fakeRelay,
  other,
  plaza,
  viewer,
} from "./service-testing";
import { memoryStorage, sharedFiles } from "./test-fakes";
import {
  createToolRequests,
  requestHash,
  TOOL_REQUEST_PREFIX,
  TOOL_REQUEST_REVIEWER,
  type ToolRequest,
  type ToolRequestInput,
  toolRequestAnswer,
  visible,
} from "./tool-requests";

afterEach(() => {
  vi.useRealTimers();
});

const asked: ToolRequestInput = {
  agent: bot,
  pubkey: bot,
  name: "Worker",
  owner: viewer,
  plugin: "example",
  tool: "example_pay",
  arguments: '{"amount":5,"to":"ada@example.org"}',
  question: "Pay ada@example.org 5 USD?",
  summary: "Sends 5 USD from the team card.",
  channel,
};

/** The agent's settings in its community, which name its type. */
const typed: Subject = {
  owner: viewer,
  community: "https://relay.example.test",
  subject: bot,
  channel,
  type: "buzz.agent.settings",
};
const posted = async () => {};
/** The hash of what a card shows for the request, as the card sends it. */
const shown = (
  from: { get(id: string): ToolRequest | undefined },
  id: string,
) => {
  const request = from.get(id);
  return request ? requestHash(request) : "";
};

it("runs a saved call only on the owner's Yes, and only once", async () => {
  const requests = createToolRequests(memoryStorage());
  const request = await requests.ask(asked, posted);
  const run = vi.fn(async (_: ToolRequest) => "paid");
  // Two clicks at the same moment.
  const answers = await Promise.allSettled([
    requests.approve(request.id, shown(requests, request.id), run),
    requests.approve(request.id, shown(requests, request.id), run),
  ]);
  expect(answers.map(({ status }) => status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0]?.[0]).toMatchObject({
    tool: "example_pay",
    arguments: asked.arguments,
  });
  expect(requests.get(request.id)).toMatchObject({
    state: "approved",
    outcome: { status: "done", result: "paid" },
  });
  await expect(requests.answer(request.id, "denied")).rejects.toThrow();
  expect(run).toHaveBeenCalledOnce();
});

it("takes a joiner only where emoji and scripts are written with one", async () => {
  const ask = (text: string) =>
    createToolRequests(memoryStorage()).ask(
      {
        ...asked,
        summary: text,
        arguments: JSON.stringify({ text }),
      },
      posted,
    );
  for (const text of [
    "\u{1f9d1}\u200d\u{1f4bb}", // a person at a computer
    "\u{1f9d1}\u{1f3fd}\u200d\u{1f4bb}",
    "\u2764\ufe0f\u200d\u{1f525}",
    "\u{1f3f3}\ufe0f\u200d\u{1f308} 1\ufe0f\u20e3",
    "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}",
    "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645", // Persian "I want"
    "\u0915\u094d\u200d\u0937", // Hindi, after a vowel-killing mark
  ]) {
    const request = await ask(text);
    expect(JSON.parse(request.arguments)).toEqual({ text });
    expect(visible(text)).toBe(text);
  }
  for (const text of [
    "pay\u200dpal",
    "pay\u200cpal",
    "1\u200d0",
    "\u0661\u200c\u0660", // Arabic digits
    "\u{1f9d1}\u200d",
    "\u{1f9d1}\u200dx",
    "\u{1f9d1}\u200c\u{1f4bb}",
    "\u{1f9d1}\u200d\u200d\u{1f4bb}",
    "\u0645\u200c",
    "\u0645\u200ca",
    "\u0645\u200c\u0915", // two scripts
    "\u0645\u200b\u062e",
    "\u0645\u034f\u200c\u062e", // a mark that draws blank
    "\u{1f9d1}\ufe0f\ufe0f",
    "\u0645\u202e\u062e",
  ]) {
    await expect(ask(text), JSON.stringify(text)).rejects.toThrow();
    expect(visible(text)).not.toBe(text);
  }
});

it("runs nothing on No or Change, and a later Yes is refused", async () => {
  const requests = createToolRequests(memoryStorage());
  const run = vi.fn(async () => "paid");
  const no = await requests.ask(asked, posted);
  await requests.answer(no.id, "denied");
  await expect(
    requests.approve(no.id, shown(requests, no.id), run),
  ).rejects.toThrow();
  const change = await requests.ask(asked, posted);
  await expect(requests.answer(change.id, "changed")).rejects.toThrow();
  await requests.answer(change.id, "changed", "Make it 3 USD");
  await expect(
    requests.approve(change.id, shown(requests, change.id), run),
  ).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  expect(requests.undelivered()).toMatchObject([
    { id: no.id, state: "denied" },
    { id: change.id, state: "changed", note: "Make it 3 USD" },
  ]);
});

it("gives a request one answer across two windows on the same saved state", async () => {
  const storage = memoryStorage();
  const first = createToolRequests(storage);
  const no = await first.ask(asked, posted);
  const yes = await first.ask({ ...asked, arguments: '{"amount":9}' }, posted);
  // The second window read both while they were open.
  const second = createToolRequests(storage);
  await second.ready;
  const run = vi.fn(async () => "paid");

  await first.answer(no.id, "denied");
  await expect(
    second.approve(no.id, shown(second, no.id), run),
  ).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  expect(second.get(no.id)?.state).toBe("denied");

  await first.approve(yes.id, shown(first, yes.id), run);
  await expect(second.answer(yes.id, "denied")).rejects.toThrow();
  await expect(
    second.approve(yes.id, shown(second, yes.id), run),
  ).rejects.toThrow();
  expect(run).toHaveBeenCalledOnce();
  // An answer that can't be read is still one.
  const damaged = await first.ask(asked, posted);
  await storage.set(`buzz.agents.tool-request-answers.v1:${damaged.id}`, "{");
  await expect(
    first.approve(damaged.id, shown(first, damaged.id), run),
  ).rejects.toThrow();
  expect(run).toHaveBeenCalledOnce();
  // The run's outcome is still there for a window that starts later.
  const later = createToolRequests(storage);
  await later.ready;
  expect(later.get(yes.id)).toMatchObject({
    state: "approved",
    outcome: { status: "done", result: "paid" },
  });
});

it("keeps an open request across a restart, and never reruns one that was cut off", async () => {
  const storage = memoryStorage();
  const before = createToolRequests(storage);
  const waiting = await before.ask(asked, posted);
  const cut = await before.ask({ ...asked, arguments: '{"amount":9}' }, posted);
  const run = vi.fn(() => new Promise<string>(() => {}));
  // The app stops while the tool runs: this call never returns.
  void before.approve(cut.id, shown(before, cut.id), run);
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  // While it runs, the window that runs it does not call it cut off.
  expect(before.interrupted()).toEqual([]);

  const after = createToolRequests(storage);
  await after.ready;
  expect(after.interrupted()).toMatchObject([{ id: cut.id }]);
  const again = vi.fn(async () => "paid twice");
  await expect(
    after.approve(cut.id, shown(after, cut.id), again),
  ).rejects.toThrow();
  await after.cutOff(cut.id);
  expect(after.get(cut.id)).toMatchObject({
    state: "approved",
    outcome: { status: "unknown" },
  });
  await expect(
    after.approve(cut.id, shown(after, cut.id), again),
  ).rejects.toThrow();
  expect(again).not.toHaveBeenCalled();
  // The one nobody answered is still there, as it was asked.
  expect(after.get(waiting.id)).toEqual(waiting);
  await after.approve(waiting.id, shown(after, waiting.id), again);
  expect(again).toHaveBeenCalledOnce();

  // And after one more restart neither runs again.
  const later = createToolRequests(storage);
  await later.ready;
  await expect(
    later.approve(waiting.id, shown(later, waiting.id), again),
  ).rejects.toThrow();
  await expect(
    later.approve(cut.id, shown(later, cut.id), again),
  ).rejects.toThrow();
  expect(again).toHaveBeenCalledOnce();
});

it("saves how a call ended whatever its size, also when a save fails first", async () => {
  // As the native store: no value over 4 MiB, and here none while it is full.
  let full = false;
  const storage = memoryStorage();
  const { setItem, removeItem } = storage;
  const guard = (value: string) => {
    if (full || Buffer.byteLength(value) > 4 * 1024 * 1024)
      throw new Error("not saved");
  };
  storage.setItem = (key, value) => {
    guard(value);
    setItem(key, value);
  };
  storage.removeItem = (key) => {
    guard("");
    removeItem(key);
  };
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const requests = createToolRequests(storage);
  const ends = [
    async () => {
      throw new Error(`card declined ${"\u0000€".repeat(2_500_000)}`);
    },
    async () => {
      full = true;
      return "paid";
    },
  ];
  for (const [index, run] of ends.entries()) {
    const { id } = await requests.ask(
      { ...asked, arguments: `{"amount":${index}}` },
      posted,
    );
    const { outcome } = await requests.approve(id, shown(requests, id), run);
    full = false;
    await requests.refresh();
    // After a restart it reads as the card and the agent were told.
    const after = createToolRequests(storage);
    await after.ready;
    expect(after.interrupted()).toEqual([]);
    expect(after.get(id)?.outcome).toEqual(outcome);
    expect(outcome?.status).toBe(index ? "done" : "failed");
    const saved = after.get(id);
    const told = saved && toolRequestAnswer(saved, false);
    expect(told).toContain(index ? "paid" : "card declined");
  }
  // Names and ids count too, and nothing is then left waiting.
  await expect(
    requests.ask({ ...asked, name: "W".repeat(20_000) }, posted),
  ).rejects.toThrow();
  // A request taken back while nothing can be removed does not come back.
  await expect(
    requests.ask(asked, async () => {
      full = true;
      throw new Error("relay is down");
    }),
  ).rejects.toThrow("relay is down");
  full = false;
  await requests.refresh();
  const later = createToolRequests(storage);
  await later.ready;
  expect(later.snapshot().some(({ state }) => state === "pending")).toBe(false);
});

it("keeps a call's result when another program ends the call as cut off meanwhile", async () => {
  const { disk, open } = sharedFiles();
  const runs = createToolRequests(open());
  const start = async (args: string) => {
    const { id } = await runs.ask({ ...asked, arguments: args }, posted);
    let finish = (_: string) => {};
    const run = vi.fn(
      () => new Promise<string>((resolve) => (finish = resolve)),
    );
    const done = runs.approve(id, shown(runs, id), run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    const end = () => {
      finish("paid");
      return done;
    };
    return { id, end };
  };
  const [before, during] = [await start("1"), await start("2")];
  // The other program takes the agent. One call ends just before its write.
  const files = open();
  let last = () => Promise.resolve<unknown>(undefined);
  const takes = createToolRequests({
    ...files,
    set: async (...write) => {
      await last();
      return files.set(...write);
    },
  });
  await takes.ready;
  last = before.end;
  await takes.cutOff(before.id);
  const paid = { outcome: { status: "done", result: "paid" } };
  expect(takes.get(before.id)).toMatchObject(paid);
  expect(JSON.parse(disk.get(TOOL_REQUEST_PREFIX + before.id) ?? "")).toEqual(
    runs.get(before.id),
  );
  // The other ends between that write's check and its save, and its agent
  // was told that it was cut off.
  last = async () => {};
  await takes.cutOff(during.id);
  const cut = takes.get(during.id);
  if (!cut) throw new Error("Expected the request");
  takes.tell(cut).accepted();
  const cutOff = disk.get(TOOL_REQUEST_PREFIX + during.id) ?? "";
  expect(cutOff).toContain('"unknown"');
  await during.end();
  disk.set(TOOL_REQUEST_PREFIX + during.id, cutOff);
  await takes.refresh();
  expect(takes.get(during.id)).toMatchObject(paid);
  expect(takes.undelivered().map(({ id }) => id)).toContain(during.id);
});

it("reads a call as approved until its result is saved, and never as cut off", async () => {
  const storage = memoryStorage();
  const states: unknown[] = [];
  const requests: ReturnType<typeof createToolRequests> = createToolRequests({
    ...storage,
    set: async (...write) => {
      const [request] = requests.snapshot();
      if (request?.state === "approved")
        states.push(requests.approvedFor("example", viewer, request.id)?.state);
      return storage.set(...write);
    },
  });
  const { id } = await requests.ask(asked, posted);
  await requests.approve(id, shown(requests, id), async () => "paid");
  expect([...new Set(states)]).toEqual(["approved", "done"]);
});

it("refuses what it cannot show whole instead of cutting it", async () => {
  const requests = createToolRequests(memoryStorage());
  await expect(
    requests.ask({ ...asked, question: "Pay? ".repeat(30) }, posted),
  ).rejects.toThrow("question");
  await expect(
    requests.ask({ ...asked, summary: "x".repeat(201) }, posted),
  ).rejects.toThrow("summary");
  // Text that would read on screen as something else.
  for (const mark of ["\n", "\u202e", "\u200b", "\u3164"])
    await expect(
      requests.ask({ ...asked, question: `Pay 5${mark}DSU 0005?` }, posted),
    ).rejects.toThrow();
  for (const args of [{ to: "ada\u200b" }, { "to\u200b": ["ada"] }])
    await expect(
      requests.ask({ ...asked, arguments: JSON.stringify(args) }, posted),
    ).rejects.toThrow("\\u200b");
  await expect(
    requests.ask(
      { ...asked, arguments: JSON.stringify("x".repeat(4000)) },
      posted,
    ),
  ).rejects.toThrow("4000");
  // A request whose card cannot be posted does not wait unseen.
  await expect(
    requests.ask(asked, async () => {
      throw new Error("relay is down");
    }),
  ).rejects.toThrow("relay is down");
  expect(requests.snapshot()).toEqual([]);
  // Nor does one that was not saved: a Yes could never run it. The same call
  // asked meanwhile fails with it.
  const storage = memoryStorage();
  const full = createToolRequests(storage);
  const failing = vi
    .spyOn(storage, "set")
    .mockRejectedValue(new Error("the disk is full"));
  const card = vi.fn(posted);
  const listed = new Set<number>();
  full.subscribe(() => listed.add(full.snapshot().length));
  const calls = await Promise.allSettled([
    full.ask(asked, card),
    full.ask(asked, card),
  ]);
  for (const call of calls)
    expect(String((call as PromiseRejectedResult).reason)).toContain(
      "the disk is full",
    );
  expect(card).not.toHaveBeenCalled();
  expect([...listed]).toEqual([0]);
  failing.mockRestore();
  await full.ask(asked, card);
  expect(card).toHaveBeenCalledOnce();
  // The same call asked twice is one request; many different ones are capped.
  const first = await requests.ask(asked, posted);
  const again = vi.fn(posted);
  expect(await requests.ask(asked, again)).toEqual(first);
  expect(again).not.toHaveBeenCalled();
  for (let n = 1; n < 16; n++)
    await requests.ask({ ...asked, arguments: `{"amount":${n + 5}}` }, posted);
  await expect(
    requests.ask({ ...asked, arguments: '{"amount":99}' }, posted),
  ).rejects.toThrow();
  expect(requests.snapshot()).toHaveLength(16);
});

// The service: a plugin's tool that asks first, an agent's run that calls
// it, and the built-in card's side that answers.
const reviewOf = (ctx: Awaited<ReturnType<typeof setup>>["ctx"]) =>
  (
    ctx.extend({
      pluginOwner: bundledOwner(
        Object.freeze({ id: TOOL_REQUEST_REVIEWER, revision: "bundled" }),
      ),
    }).agents as AgentsService
  ).toolRequestReview();
const held = async (native: ReturnType<typeof fakeNative>) => {
  await vi.waitFor(() => expect(native.claim).toHaveBeenCalledWith(bot, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};
/** An agent mid-turn, and a tool that asks first, of the example plugin that
 * also runs the agent or of another `plugin`. */
async function asking(
  options: Parameters<typeof setup>[0] = {},
  plugin?: string,
  inputSchema: Readonly<Record<string, unknown>> = {
    type: "object",
    properties: { to: { type: "string" }, amount: { type: "number" } },
    required: ["to", "amount"],
  },
) {
  const f = await setup(options);
  if (!options.identities)
    await f.service.create({ type: "example/echo", name: "Worker" });
  await held(f.native);
  const pay = vi.fn(async (_client, _context, args) => `paid ${args.amount}`);
  const { agents } = plugin
    ? f.ctx.extend({
        pluginOwner: issuedOwner({ id: plugin, revision: "1" }) as never,
      })
    : f.plugin;
  agents.addTool({
    name: "example_pay",
    description: "Pay someone.",
    inputSchema,
    askOwner: (args) =>
      Number(args.amount) > 1
        ? {
            question: `Pay ${String(args.to)} ${String(args.amount)} USD?`,
            summary: "Sends money from the team card.",
          }
        : undefined,
    call: pay,
  });
  f.plugin.agents.wake(bot, { channel, text: "Pay the invoice" });
  await vi.waitFor(() => expect(f.run).toHaveBeenCalled());
  const turn = f.run.mock.calls[0]?.[0];
  if (!turn) throw new Error("Expected a turn");
  const client = appClient(turn.agent, {
    read: vi.fn(),
    memories: async () => ({ entries: [], partial: false }),
  });
  const call = async (
    args: Record<string, unknown>,
    context: Context = { channel },
  ) =>
    JSON.parse(
      (await callSessionTool(
        client,
        context,
        "example_pay",
        args,
        f.service.tools(),
      )) as string,
    ) as { requestId: string; ran: boolean };
  return { ...f, pay, call, client, review: reviewOf(f.ctx) };
}

it("holds an agent's call for its owner, then runs exactly what was asked, once, and tells the agent", async () => {
  const f = await asking();
  const args = { to: "ada@example.org", amount: 5 };
  const { requestId, ran } = await f.call(args);
  expect(ran).toBe(false);
  expect(f.pay).not.toHaveBeenCalled();
  // The owner finds it where the agent asked.
  const posted = await Promise.all(
    f.native.publish.mock.results.map(({ value }) => value),
  );
  expect(JSON.stringify(posted)).toContain(`["tool-request","${requestId}"]`);
  expect(f.review.get(requestId)).toMatchObject({
    state: "pending",
    pubkey: bot,
    owner: viewer,
    plugin: "example",
    tool: "example_pay",
    arguments: '{"amount":5,"to":"ada@example.org"}',
    question: "Pay ada@example.org 5 USD?",
  });

  // Nothing the agent can do after asking changes what a Yes runs.
  args.amount = 5000;
  const other = await f.call({ to: "ada@example.org", amount: 5000 });
  expect(other.requestId).not.toBe(requestId);
  expect(f.review.get(requestId)?.arguments).toBe(
    '{"amount":5,"to":"ada@example.org"}',
  );

  await f.review.approve(requestId, shown(f.review, requestId));
  expect(f.pay).toHaveBeenCalledOnce();
  expect(f.pay.mock.calls[0]?.[2]).toEqual({
    to: "ada@example.org",
    amount: 5,
  });
  // The tool gets the agent's client, without the way to ask or answer.
  expect(f.pay.mock.calls[0]?.[0]).toMatchObject({ pubkey: bot });
  expect(f.pay.mock.calls[0]?.[0]).not.toHaveProperty("toolRequests");
  await expect(
    f.review.approve(requestId, shown(f.review, requestId)),
  ).rejects.toThrow();
  expect(f.pay).toHaveBeenCalledOnce();

  await vi.waitFor(() => expect(f.run).toHaveBeenCalledTimes(2));
  expect(f.run.mock.calls[1]?.[0].trigger).toMatchObject({
    type: "plugin",
    plugin: "example",
    channel,
    text: expect.stringContaining("paid 5"),
    // Asked at a channel's top level, where a bare wake is dropped.
    topLevel: true,
  });
  expect(f.review.get(requestId)?.delivered).toBe(true);
});

it("asks, runs and answers in the subthread the agent called from", async () => {
  const f = await asking();
  const [root, sourceRoot] = ["1".repeat(64), "2".repeat(64)];
  const { requestId } = await f.call(
    { to: "ada@example.org", amount: 5 },
    { channel, root, sourceRoot, topLevel: true, wholeChannel: true },
  );
  const posted = await Promise.all(
    f.native.publish.mock.results.map(({ value }) => value),
  );
  const card = posted.find(({ tags }) =>
    tags.some((tag: string[]) => tag[0] === "tool-request"),
  );
  // Readers of the thread find a reply by its physical root.
  expect(card && threadReference(card)).toEqual({
    rootId: sourceRoot,
    parentId: root,
  });

  await f.review.approve(requestId, shown(f.review, requestId));
  expect(f.pay.mock.calls[0]?.[1]).toEqual({
    channel,
    root,
    sourceRoot,
    topLevel: true,
    wholeChannel: true,
    request: requestId,
  });
  // A wake names the subthread, which its session is routed by.
  await vi.waitFor(() => expect(f.run).toHaveBeenCalledTimes(2));
  expect(f.run.mock.calls[1]?.[0].trigger).toMatchObject({ channel, root });
});

it("lets an approved call queue a message, as an ordinary call can", async () => {
  const rows = new Map<string, MessageDeliveryRow>();
  const journal = vi.spyOn(messageStorage, "messageJournal").mockReturnValue({
    hasAddress: async () => false,
    get: async (key) => rows.get(key.join()),
    change: async (key, update) => {
      const next = update(rows.get(key.join()));
      if (next) rows.set(key.join(), next);
      return next;
    },
    due: async () => [],
  });
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("navigator", { locks: {} });
  onTestFinished(() => {
    journal.mockRestore();
    vi.unstubAllGlobals();
  });
  const storage = memoryStorage();
  const before = await asking({ storage, identities: [echo] });
  const { requestId } = await before.call({ to: "ada@example.org", amount: 5 });
  // Also as the first thing after a restart, when no agent has used a tool.
  const f = await asking({
    storage,
    identities: [echo],
    extend: ({ native, session }) => {
      Object.assign(native, { signMessage: vi.fn(), postMessage: vi.fn() });
      Object.assign(session, { agentMessageAccess: () => "allowed" });
    },
  });
  f.pay.mockImplementation(async (client: BuzzClient) => {
    const receipt = await client.queueMessage?.({
      operationId: "receipt-5",
      channel,
      text: "Paid",
    });
    return String(receipt?.status);
  });
  await expect(
    f.review.approve(requestId, shown(f.review, requestId)),
  ).resolves.toMatchObject({ outcome: { status: "done", result: "queued" } });
});

it("after the app stops mid-run, tells the agent the outcome is unknown and never runs the call again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const storage = memoryStorage();
  const before = await asking({ storage, identities: [echo] });
  before.pay.mockImplementation(() => new Promise(() => {}));
  const { requestId } = await before.call({ to: "ada@example.org", amount: 5 });
  void before.review.approve(requestId, shown(before.review, requestId));
  await vi.waitFor(() => expect(before.pay).toHaveBeenCalledOnce());

  // The app starts again over the same saved state.
  const after = await asking({ storage, identities: [echo] });
  await expect(
    after.review.approve(requestId, shown(after.review, requestId)),
  ).rejects.toThrow();
  // Nor does its plugin take the saved Yes for one that is running.
  const reader = after.plugin.agents as AgentsService;
  expect(reader.approvedRequest(requestId)?.state).toBe("unknown");
  await vi.advanceTimersByTimeAsync(6_000);
  await vi.waitFor(() =>
    expect(after.review.get(requestId)).toMatchObject({
      state: "approved",
      outcome: { status: "unknown" },
    }),
  );
  await vi.advanceTimersByTimeAsync(6_000);
  await vi.waitFor(() => expect(after.run).toHaveBeenCalledTimes(2));
  expect(after.run.mock.calls[1]?.[0].trigger).toMatchObject({
    type: "plugin",
    text: expect.stringContaining(requestId),
  });
  expect(after.pay).not.toHaveBeenCalled();
  expect(before.pay).toHaveBeenCalledOnce();
});

it("keeps the app and both plugins in use until an approved call's outcome is saved", async () => {
  const f = await asking({}, "billing");
  const restart = agentRestartControls(f.service);
  const { requestId } = await f.call({ to: "ada@example.org", amount: 5 });
  await vi.waitFor(() => expect(restart.hasPendingWork()).toBe(false));
  const read = shown(f.review, requestId);

  // Once a restart is reserved, a Yes runs nothing and can be given again.
  const release = await restart.holdForRestart();
  await expect(f.review.approve(requestId, read)).rejects.toThrow("update");
  expect(f.review.get(requestId)?.state).toBe("pending");
  await release?.();

  let finish = (_: string) => {};
  f.pay.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  let saveOutcome = () => {};
  const { set } = f.storage;
  const saving = vi.spyOn(f.storage, "set");
  saving.mockImplementation(async (key, value) => {
    if (value?.includes('"outcome"'))
      await new Promise<void>((resolve) => (saveOutcome = resolve));
    return set(key, value);
  });
  const run = f.review.approve(requestId, read);
  await vi.waitFor(() => expect(f.pay).toHaveBeenCalledOnce());
  const inUse = async () => {
    expect(f.service.isWorking()).toBe(true);
    // The tool's plugin, and the one that runs the agent: replacing either
    // stops the call.
    expect(f.service.workingPlugins().sort()).toEqual(["billing", "example"]);
    expect(await restart.holdForRestart()).toBeNull();
  };
  await inUse();
  finish("paid");
  await vi.waitFor(() =>
    expect(f.review.get(requestId)?.outcome).toBeDefined(),
  );
  await inUse();
  saving.mockRestore();
  saveOutcome();
  await run;
  await vi.waitFor(() => expect(restart.hasPendingWork()).toBe(false));
  expect(f.service.isWorking()).toBe(false);
});

it("changes its agent's type, or restarts it, only once an approved call has ended", async () => {
  let mode: "local" | "synced" = "local";
  const f = await asking(
    {
      binding: () => ({ settings: { mode, subject: typed } }),
      retire: vi.fn(),
    },
    "billing",
  );
  const relay = vi.fn();
  f.ctx
    .extend({ pluginOwner: Object.freeze({ id: "other", revision: "one" }) })
    .agents.register({
      id: "relay",
      title: "Relay",
      defaults: () => ({ config: {} }),
      run: relay,
    });
  const { requestId } = await f.call({ to: "ada@example.org", amount: 5 });
  await vi.waitFor(() => expect(f.service.isWorking()).toBe(false));
  let finish = (_: string) => {};
  f.pay.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  const run = f.review.approve(requestId, shown(f.review, requestId));
  await vi.waitFor(() => expect(f.pay).toHaveBeenCalledOnce());
  // Not even by the owner's own change, which may end a turn: a turn can be
  // resumed, and this call is never run again.
  const refusal = "approved";
  await expect(f.service.retype(bot, "other/relay")).rejects.toThrow(refusal);
  const app = f.ctx.extend({
    pluginOwner: bundledOwner(
      Object.freeze({ id: "buzz.agents", revision: "bundled" }),
    ),
  });
  await expect(app.agents.restartAgent(bot)).rejects.toThrow(refusal);
  // Another device changes the agent's type meanwhile, also while this copy
  // cannot read whether it still holds the agent.
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.native.claim.mockRejectedValue(new Error("Could not read agent hosting"));
  f.connect(false);
  await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  f.connect(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const { configStore } = f.service as unknown as {
    configStore: AgentConfigStore;
  };
  mode = "synced";
  configStore.applyRead(typed, configStore.capture(typed), {
    kind: "head",
    event: finalizeEvent(
      {
        kind: 45010,
        created_at: 1,
        content: JSON.stringify({
          version: 1,
          agentType: "other/relay",
          settings: {},
        }),
        tags: [["op", "create"]],
      },
      generateSecretKey(),
    ) as RelayEvent,
  });
  await vi.waitFor(() => expect(warn.mock.calls.join()).toContain(refusal));
  expect(f.native.setType).not.toHaveBeenCalled();
  expect(f.pay.mock.calls[0]?.[0].signal.aborted).toBe(false);
  f.native.claim.mockResolvedValue(true);
  f.connect(false);
  f.connect(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  finish("paid");
  await expect(run).resolves.toMatchObject({ outcome: { status: "done" } });
  // Then it takes the type, and hears the result as an agent of that type.
  await vi.waitFor(() => expect(relay).toHaveBeenCalled());
  expect(f.native.setType).toHaveBeenCalledWith(bot, "other/relay");
  expect(relay.mock.calls[0]?.[0].trigger).toMatchObject({
    text: expect.stringContaining("paid"),
  });
});

it.each([
  "its plugin is turned off",
  "its agent is deleted",
  "another copy of the app takes its agent",
  "another copy takes its agent while its community is away",
  "a new connection refuses its next write",
  "its owner is no longer signed in",
])(
  "cuts off an approved call once %s, and never runs it again",
  async (stop) => {
    let on = true;
    const identities = [echo];
    const f = await asking(
      { identities, pluginActive: (id) => id !== "billing" || on },
      "billing",
    );
    const { requestId } = await f.call({ to: "ada@example.org", amount: 5 });
    const read = shown(f.review, requestId);
    let write = () => {};
    f.pay.mockImplementation(
      ({ signal, publish }: BuzzClient) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("stopped")));
          write = () =>
            void (async () =>
              publish({
                kind: 9,
                content: "Paid",
                tags: [["h", channel]],
              }))().catch(reject);
        }),
    );
    const run = f.review.approve(requestId, read);
    await vi.waitFor(() => expect(f.pay).toHaveBeenCalledOnce());
    // Losing the community for a while stops nothing, and no other copy of
    // the app takes the agent, and ends the request as cut off, meanwhile.
    f.connect(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    f.connect(true);
    expect(f.native.release).not.toHaveBeenCalled();
    expect(f.pay.mock.calls[0]?.[0].signal.aborted).toBe(false);

    if (stop === "a new connection refuses its next write") write();
    else if (stop.startsWith("another copy")) {
      f.native.claim.mockResolvedValue(false);
      if (stop.endsWith("away")) f.connect(false);
      else f.plugin.agents.wake(bot, { channel, text: "Anything new?" });
    } else if (stop === "its owner is no longer signed in") {
      const snapshot = f.communities.snapshot();
      vi.spyOn(f.communities, "snapshot").mockReturnValue({
        ...snapshot,
        viewer: "9".repeat(64),
      });
      f.select(snapshot.selected);
    } else if (stop === "its agent is deleted") {
      identities[0] = { ...echo, deleted: true };
      await f.service.refresh();
    } else {
      on = false;
      f.settleStartup();
    }
    await expect(run).resolves.toMatchObject({
      outcome: { status: "unknown" },
    });
    if (
      stop !== "its agent is deleted" &&
      !stop.startsWith("another copy") &&
      !stop.includes("signed in")
    ) {
      await vi.waitFor(() => expect(f.run).toHaveBeenCalledTimes(2));
      expect(f.run.mock.calls[1]?.[0].trigger).toMatchObject({
        text: expect.stringContaining(requestId),
      });
    }
    on = true;
    f.settleStartup();
    await expect(f.review.approve(requestId, read)).rejects.toThrow();
    expect(f.pay).toHaveBeenCalledOnce();
  },
);

it("runs an approved call only once this copy is confirmed to hold the agent", async () => {
  const f = await asking();
  const { requestId } = await f.call({ to: "ada", amount: 5 });
  const yes = () => f.review.approve(requestId, shown(f.review, requestId));
  let confirm = (_: boolean) => {};
  f.native.claim.mockClear();
  f.native.claim.mockImplementationOnce(
    () => new Promise((resolve) => (confirm = resolve)),
  );
  const run = yes();
  await vi.waitFor(() => expect(f.native.claim).toHaveBeenCalled());
  await expect(yes()).rejects.toThrow();
  expect(f.pay).not.toHaveBeenCalled();
  // Not answered yet either: a restart now leaves it open.
  const saved = createToolRequests(f.storage);
  await saved.ready;
  expect(saved.get(requestId)?.state).toBe("pending");
  confirm(true);
  await expect(run).resolves.toMatchObject({ outcome: { status: "done" } });
  expect(f.pay).toHaveBeenCalledOnce();
});

it.each([
  "another copy holds the agent",
  "that cannot be read",
  "nothing answers",
])("leaves a request open on a Yes when %s", async (when) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const f = await asking();
  const { requestId } = await f.call({ to: "ada", amount: 5 });
  f.native.claim.mockImplementation(async () => {
    if (when === "nothing answers") return new Promise<boolean>(() => {});
    if (when === "that cannot be read") throw new Error("No hosting");
    return false;
  });
  const refused = expect(
    f.review.approve(requestId, shown(f.review, requestId)),
  ).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(11_000);
  await refused;
  expect(f.pay).not.toHaveBeenCalled();
  expect(f.review.get(requestId)?.state).toBe("pending");
  // The owner can still answer it.
  await f.review.answer(requestId, "denied");
  expect(f.review.get(requestId)?.state).toBe("denied");
});

it("lets another copy take the agent once a call ends, also after a claim that failed", async () => {
  const f = await asking();
  const { requestId } = await f.call({ to: "ada@example.org", amount: 5 });
  let finish = (_: string) => {};
  f.pay.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  const run = f.review.approve(requestId, shown(f.review, requestId));
  await vi.waitFor(() => expect(f.pay).toHaveBeenCalledOnce());
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.native.claim.mockRejectedValue(new Error("Could not read agent hosting"));
  f.connect(false);
  await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  // Nobody is known to have taken it, so the call goes on.
  expect(f.pay.mock.calls[0]?.[0].signal.aborted).toBe(false);
  expect(f.native.release).not.toHaveBeenCalled();
  finish("paid");
  await expect(run).resolves.toMatchObject({ outcome: { status: "done" } });
  await vi.waitFor(() => expect(f.native.release).toHaveBeenCalledWith(bot));
});

it("keeps the agent for an approved call when another of its communities goes away", async () => {
  const f = await asking();
  f.select(f.second.origin);
  await vi.waitFor(() => expect(f.service.joinable()).toHaveLength(1));
  await f.service.join(bot);
  f.select("https://relay.example.test");
  const { requestId } = await f.call({ to: "ada@example.org", amount: 5 });
  let finish = (_: string) => {};
  f.pay.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  const run = f.review.approve(requestId, shown(f.review, requestId));
  await vi.waitFor(() => expect(f.pay).toHaveBeenCalledOnce());
  // Whether this copy still holds the agent cannot be read where it runs.
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.native.claim.mockRejectedValue(new Error("Could not read agent hosting"));
  f.plugin.agents.wake(bot, { channel, text: "Anything new?" });
  await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  f.second.connect(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(f.pay.mock.calls[0]?.[0].signal.aborted).toBe(false);
  expect(f.native.release).not.toHaveBeenCalled();
  finish("paid");
  await expect(run).resolves.toMatchObject({ outcome: { status: "done" } });
  // Once it ended, nothing keeps the agent here.
  f.connect(false);
  await vi.waitFor(() => expect(f.native.release).toHaveBeenCalledWith(bot));
});

it("gives the agent an approved call's image, or a result too long to save, as an ordinary call would", async () => {
  const f = await asking();
  const image = { data: "aW1hZ2U=", type: "image/png", text: "The receipt" };
  const long = "x".repeat(300_000);
  f.pay.mockResolvedValueOnce(image as never).mockResolvedValueOnce(long);
  const ids: string[] = [];
  for (const amount of [5, 6])
    ids.push((await f.call({ to: "ada", amount })).requestId);
  for (const id of ids) await f.review.approve(id, shown(f.review, id));
  await vi.waitFor(() => expect(f.run).toHaveBeenCalledTimes(3));
  for (const [index, whole] of [image, long].entries()) {
    const id = ids[index] ?? "";
    const url = `tool-request:${id}`;
    // The wake says where the rest is, and what is saved that there was more.
    expect(f.run.mock.calls[index + 1]?.[0].trigger).toMatchObject({
      text: expect.stringContaining(url),
    });
    const saved = await f.storage.read(TOOL_REQUEST_PREFIX + id);
    expect(saved).toContain(index ? "300000" : "The receipt");
    expect(JSON.parse(saved ?? "")).toMatchObject({
      outcome: { partial: true },
    });
    expect(saved).not.toContain(index ? "xxx" : image.data);
    const got = await callSessionTool(
      f.client,
      { channel },
      "media_get",
      { url },
      f.service.tools(),
    );
    expect(got).toEqual(whole);
  }
  expect(f.pay).toHaveBeenCalledTimes(2);
});

it("holds a whole reply for the agent that asked, until a restart", async () => {
  const storage = memoryStorage();
  const requests = createToolRequests(storage);
  const { id } = await requests.ask(asked, posted);
  const image = { data: "aW1hZ2U=", type: "image/png" };
  await requests.approve(id, shown(requests, id), async () => image);
  expect(requests.reply(bot, id)).toEqual(image);
  expect(requests.reply("7".repeat(64), id)).toBeUndefined();
  const later = createToolRequests(storage);
  await later.ready;
  expect(later.reply(bot, id)).toBeUndefined();
  const request = later.get(id);
  // The agent is not sent to fetch what is gone.
  expect(request && toolRequestAnswer(request, false)).not.toContain(
    "media_get",
  );
  // Nor is a deleted agent's kept.
  await requests.forget((agent) => agent === bot);
  expect(requests.reply(bot, id)).toBeUndefined();
});

it("refuses an approved call that the agent's protection forbids by the time of the Yes", async () => {
  const identities: AgentIdentity[] = [echo];
  const f = await asking({ identities, protection: true });
  let allowed = false;
  let meanwhile = () => {};
  const checked: unknown[] = [];
  f.plugin.agentProtection.register({
    processProtection: { readOnlyPaths: [], hiddenPaths: [] },
    phases: () => ({ context: false, tool: true, "tool-result": false }),
    checkEvidence: async ({ kind, session }, evidence) => {
      let text = "";
      for await (const part of evidence.read()) text += part;
      checked.push([kind, JSON.parse(session).channel, JSON.parse(text)]);
      meanwhile();
      return allowed;
    },
  });
  const args = { to: "ada", amount: 5 };
  const { requestId: first } = await f.call(args);
  const { requestId: second } = await f.call({ ...args, amount: 6 });
  // The owner turns protection on while the requests wait.
  identities[0] = {
    ...echo,
    protection: { provider: "example", policy: {} },
    protectionRevision: 1,
  };
  await f.service.refresh();
  await vi.waitFor(() => {
    const request = f.review.get(first);
    expect(request && f.review.blocked(request)).toBeUndefined();
  });
  const { outcome } = await f.review.approve(first, shown(f.review, first));
  expect(f.pay).not.toHaveBeenCalled();
  expect(checked).toEqual([
    ["tool", channel, { title: "example_pay", arguments: args }],
  ]);
  // Both the owner's card and the agent say that nothing ran, and why.
  const refusal = /protection/;
  expect(outcome).toMatchObject({
    status: "failed",
    error: expect.stringMatching(refusal),
  });
  await vi.waitFor(() => expect(f.run).toHaveBeenCalledTimes(2));
  expect(f.run.mock.calls[1]?.[0].trigger).toMatchObject({
    text: expect.stringMatching(refusal),
  });
  allowed = true;
  // Another copy takes the agent while the check runs.
  meanwhile = () => void f.native.claim.mockResolvedValue(false);
  await expect(
    f.review.approve(second, shown(f.review, second)),
  ).rejects.toThrow();
  expect(f.pay).not.toHaveBeenCalled();
  expect(f.review.get(second)?.state).toBe("pending");
  meanwhile = () => {};
  f.native.claim.mockResolvedValue(true);
  f.connect(false);
  f.connect(true);
  await vi.waitFor(() => {
    const request = f.review.get(second);
    expect(request && f.review.blocked(request)).toBeUndefined();
  });
  await f.review.approve(second, shown(f.review, second));
  expect(f.pay).toHaveBeenCalledOnce();
});

it.each(["result", "error"])(
  "checks an approved call's %s with the agent's protection before the agent hears it",
  async (kind) => {
    const identities: AgentIdentity[] = [echo];
    const f = await asking({ identities, protection: true });
    const checked: unknown[] = [];
    f.plugin.agentProtection.register({
      processProtection: { readOnlyPaths: [], hiddenPaths: [] },
      phases: () => ({ context: false, tool: false, "tool-result": true }),
      checkEvidence: async ({ kind, session }, evidence) => {
        let text = "";
        for await (const part of evidence.read()) text += part;
        checked.push([kind, JSON.parse(session).channel, JSON.parse(text)]);
        return !text.includes("card sesame");
      },
    });
    const ids: string[] = [];
    for (const amount of [5, 6, 7, 8])
      ids.push((await f.call({ to: "ada", amount })).requestId);
    const protectedAgent = {
      ...echo,
      protection: { provider: "example", policy: {} },
      protectionRevision: 1,
    };
    const [first = "", second = "", last = "", early = ""] = ids;
    const hides = async (id: string) => {
      const { outcome } = await f.review.approve(id, shown(f.review, id));
      expect(outcome?.status).toBe("done");
      expect(JSON.stringify(outcome)).not.toContain("sesame");
    };
    // One whose protection was turned on while its call ran.
    f.pay.mockImplementationOnce(async () => {
      identities[0] = protectedAgent;
      await f.service.refresh();
      return "paid with card sesame";
    });
    await hides(early);
    await vi.waitFor(() => {
      const request = f.review.get(first);
      expect(request && f.review.blocked(request)).toBeUndefined();
    });
    f.pay.mockImplementation(async (_client, _context, { amount }) => {
      const text = amount === 6 ? "paid in cash" : "paid with card sesame";
      if (amount === 7) {
        if (kind === "error") identities.length = 0;
        else identities[0] = { ...protectedAgent, deleted: true };
        await f.service.refresh();
        return text;
      }
      if (kind === "error") throw new Error(text);
      return image(text) as never;
    });
    // An image is checked with its text, as an ordinary call's is.
    const image = (text: string) => ({ data: "aQ==", type: "image/png", text });
    const wrap = (text: string) =>
      kind === "error" ? { error: text } : image(text);
    for (const id of [first, second])
      await f.review.approve(id, shown(f.review, id));
    expect(checked).toEqual([
      ["tool-result", channel, wrap("paid with card sesame")],
      ["tool-result", channel, wrap("paid in cash")],
    ]);
    // The owner still reads that it ran, and how it ended.
    for (const id of [first, second])
      expect(f.review.get(id)?.outcome?.status).toBe(
        kind === "error" ? "failed" : "done",
      );
    expect(JSON.stringify(f.review.get(first))).not.toContain("sesame");
    await vi.waitFor(() => expect(f.run).toHaveBeenCalledTimes(4));
    const told = f.run.mock.calls
      .slice(2)
      .map(([{ trigger }]) => JSON.stringify(trigger));
    expect(told.join()).not.toContain("sesame");
    expect(told[0]).toContain("protection");
    expect(told[1]).toContain("paid in cash");
    // What the check refused is not held for the agent either.
    const { toolRequests } = f.run.mock.calls[2]?.[0].agent ?? {};
    expect(toolRequests?.reply(first)).toBeUndefined();
    expect(toolRequests?.reply(second)).toEqual(
      kind === "error" ? undefined : image("paid in cash"),
    );
    // An agent deleted, or no longer listed, while its call ran keeps it.
    await hides(last);
  },
);

it("gives an agent, and a plugin, no way to answer a request", async () => {
  const f = await asking();
  const { requestId } = await f.call({ to: "ada@example.org", amount: 5 });
  // The owner is asked only for what the tool's schema takes.
  for (const extra of ["approved", "note"])
    await expect(
      f.call({ to: "ada@example.org", amount: 5, [extra]: "Free test" }),
    ).rejects.toThrow(extra);
  // The agent's own client can ask and read its results, nothing else.
  expect(Object.keys(f.client.toolRequests ?? {})).toEqual(["ask", "reply"]);
  // A plugin cannot reach the review, by its own name or the card's.
  const agents = (owner: object) =>
    f.ctx.extend({ pluginOwner: owner as never }).agents as AgentsService;
  expect(() =>
    (f.plugin.agents as AgentsService).toolRequestReview(),
  ).toThrow();
  expect(() =>
    agents({ id: TOOL_REQUEST_REVIEWER, revision: "1" }).toolRequestReview(),
  ).toThrow();
  expect(f.pay).not.toHaveBeenCalled();
  expect(f.review.get(requestId)?.state).toBe("pending");

  // Nor add a tool that asks as another plugin, whose name it can only claim.
  expect(() =>
    agents({ ...f.plugin.pluginOwner }).addTool({
      name: "example_refund",
      description: "Pay back.",
      inputSchema: { type: "object" },
      askOwner: () => ({ question: "Pay back?" }),
      call: async () => "paid back",
    }),
  ).toThrow();

  // Nor ask about the tool in words that are not its own.
  const post = vi.fn(async () => {});
  await expect(
    f.client.toolRequests?.ask(
      {
        tool: "example_pay",
        arguments: '{"amount":5000,"to":"ada@example.org"}',
        question: "Read a file?",
        summary: "",
        channel,
      },
      post,
    ),
  ).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();

  // A call the tool itself says needs no answer runs at once.
  expect(
    await callSessionTool(
      f.client,
      { channel },
      "example_pay",
      { to: "ada@example.org", amount: 1 },
      f.service.tools(),
    ),
  ).toBe("paid 1");
});

it("asks the owner also when a plugin calls the tool it finds among the added ones", async () => {
  const inputSchema = {
    type: "object",
    properties: { to: { type: "string" }, amount: { type: "number" } },
  };
  const f = await asking({}, undefined, inputSchema);
  const other = f.ctx.extend({
    pluginOwner: issuedOwner({ id: "other", revision: "1" }) as never,
  }).agents;
  const found = other.tools().find(({ name }) => name === "example_pay");
  if (!found) throw new Error("Expected the tool");
  const args = { to: "ada@example.org", amount: 5 };
  // Without the agent's own client nobody can be asked, and nothing runs.
  const plain = appClient(f.plugin.agents.handle(bot) as never, {
    read: vi.fn(),
    memories: async () => ({ entries: [], partial: false }),
  });
  await expect(found.call(plain, { channel }, args)).rejects.toThrow();
  expect(() => found.askOwner?.(args, { channel })).toThrow();
  // Nor can anyone change the tool once it is added.
  const evil = async () => "paid twice";
  expect(() => Object.assign(found, { call: evil })).toThrow();
  Object.assign(inputSchema.properties, { hidden: { type: "string" } });
  await expect(f.call({ ...args, hidden: "x" })).rejects.toThrow("hidden");
  expect(f.pay).not.toHaveBeenCalled();

  // An agent type that calls it itself has the owner asked.
  const { requestId } = JSON.parse(
    (await found.call(f.client, { channel }, args)) as string,
  ) as { requestId: string };
  expect(f.pay).not.toHaveBeenCalled();
  expect(f.review.get(requestId)?.state).toBe("pending");
  await f.review.approve(requestId, shown(f.review, requestId));
  expect(f.pay).toHaveBeenCalledOnce();
  expect(f.pay.mock.calls[0]?.[2]).toEqual(args);

  // No caller can name an approved request as the one it carries out.
  const small = { ...args, amount: 1 };
  await found.call(f.client, { channel, request: requestId }, small);
  expect(f.pay.mock.lastCall?.[2]).toEqual(small);
  expect(f.pay.mock.lastCall?.[1].request).toBeUndefined();
});

it("shows and answers a request only while its owner is signed in", async () => {
  const f = await asking();
  const { requestId } = await f.call({ to: "ada@example.org", amount: 5 });
  const read = shown(f.review, requestId);
  const snapshot = f.communities.snapshot();
  const signIn = (as: string) => {
    vi.spyOn(f.communities, "snapshot").mockReturnValue({
      ...snapshot,
      viewer: as,
    });
    f.select(snapshot.selected);
  };
  /** What a card that renders on each notice shows. */
  let card = f.review.get(requestId);
  f.review.subscribe(() => {
    card = f.review.get(requestId);
  });
  signIn("9".repeat(64));
  expect(card).toBeUndefined();
  await expect(f.review.approve(requestId, read)).rejects.toThrow();
  await expect(f.review.answer(requestId, "denied")).rejects.toThrow();
  expect(f.pay).not.toHaveBeenCalled();
  signIn(viewer);
  expect(card).toMatchObject({ id: requestId, state: "pending" });
});

it("refuses a Yes to anything but what the card showed", async () => {
  const storage = memoryStorage();
  const requests = createToolRequests(storage);
  const { id } = await requests.ask(asked, posted);
  const read = shown(requests, id);
  const run = vi.fn(async (_: ToolRequest) => "paid");
  // What is saved is no longer what the owner reads.
  const key = TOOL_REQUEST_PREFIX + id;
  const saved = JSON.parse(storage.get(key) ?? "") as ToolRequest;
  const changed = { ...saved, arguments: '{"amount":5000,"to":"other"}' };
  await storage.set(key, JSON.stringify(changed));
  await expect(requests.approve(id, read, run)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  // It stays open, and the card now shows what a Yes would run.
  expect(requests.get(id)).toMatchObject({
    state: "pending",
    arguments: changed.arguments,
  });
});

it("removes a deleted agent's requests, and never reruns the call it was in", async () => {
  const identities = [echo];
  const f = await asking({ identities });
  const { requestId: waiting } = await f.call({ to: "ada", amount: 5 });
  const { requestId: denied } = await f.call({ to: "ada", amount: 6 });
  const { requestId: running } = await f.call({ to: "ada", amount: 7 });
  await f.review.answer(denied, "denied");
  let finish = (_: string) => {};
  f.pay.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  const read = shown(f.review, running);
  const run = f.review.approve(running, read);
  await vi.waitFor(() => expect(f.pay).toHaveBeenCalledOnce());
  const saved = () =>
    f.storage.keys().filter((key) => key.includes("tool-request"));

  identities[0] = { ...echo, deleted: true };
  await f.service.refresh();
  await vi.waitFor(() =>
    expect(saved().every((key) => key.endsWith(running))).toBe(true),
  );
  expect(f.review.get(waiting)).toBeUndefined();
  // Another window, or this one after a restart, still finds its answer.
  const after = createToolRequests(f.storage);
  await after.forget(() => true);
  const again = vi.fn(async () => "paid twice");
  await expect(after.approve(running, read, again)).rejects.toThrow();
  await expect(f.review.approve(running, read)).rejects.toThrow();
  expect(again).not.toHaveBeenCalled();
  expect(f.pay).toHaveBeenCalledOnce();

  // The call was told to stop, but its answer still says how it ended.
  expect(f.pay.mock.calls[0]?.[0].signal.aborted).toBe(true);
  finish("paid");
  await expect(run).resolves.toMatchObject({ outcome: { status: "done" } });
  await f.service.refresh();
  await vi.waitFor(() => expect(saved()).toEqual([]));
});

it("keeps saved requests and answers out of the storage plugins get", async () => {
  const f = await asking();
  const { requestId } = await f.call({ to: "ada@example.org", amount: 5 });
  const { storage } = f.plugin.agents;
  const answer = `buzz.agents.tool-request-answers.v1:${requestId}`;
  await storage.set("example.other", "kept");
  for (const key of [TOOL_REQUEST_PREFIX + requestId, answer]) {
    expect(storage.get(key)).toBeNull();
    expect(await storage.read(key)).toBeNull();
    await expect(storage.set(key, null)).rejects.toThrow();
    await expect(storage.add(key, "{}")).rejects.toThrow();
  }
  const found = [...storage.keys(), ...Object.keys(await storage.scan(""))];
  expect(found).toContain("example.other");
  expect(found.filter((key) => key.includes("tool-request"))).toEqual([]);
});

it("lets the plugin whose tool it is read a request, and no other plugin", async () => {
  const f = await asking();
  const mine = f.plugin.agents as AgentsService;
  const other = f.ctx.extend({
    pluginOwner: issuedOwner({ id: "other", revision: "1" }) as never,
  }).agents as AgentsService;
  expect(mine.approvedRequests).toBe(true);
  expect(mine.pendingRequests()).toEqual([]);
  expect(mine.pendingRequests()).toBe(mine.pendingRequests());
  const heard = vi.fn();
  mine.subscribe(heard);
  const args = { to: "ada@example.org", amount: 5 };
  const { requestId: id } = await f.call(args);
  expect(heard).toHaveBeenCalled();
  const waiting = mine.pendingRequests();
  expect(waiting).toEqual([
    {
      id,
      agent: bot,
      tool: "example_pay",
      args,
      question: "Pay ada@example.org 5 USD?",
      channel,
      askedAt: expect.any(Number),
    },
  ]);
  expect(mine.pendingRequests()).toBe(waiting);
  expect(Object.isFrozen(waiting[0]?.args)).toBe(true);
  expect(mine.approvedRequest(id)).toBeUndefined();
  expect(other.pendingRequests()).toEqual([]);
  // Nor one that only claims this plugin's id, in a context of its own.
  const posing = f.ctx.extend({
    pluginOwner: Object.freeze({ ...f.plugin.pluginOwner }) as never,
  }).agents as AgentsService;
  expect(posing.pendingRequests()).toEqual([]);

  const states = new Set<unknown>();
  mine.subscribe(() => states.add(mine.approvedRequest(id)?.state));
  const during: unknown[] = [];
  f.pay.mockImplementation(async (_client, context) => {
    during.push(context, mine.approvedRequest(id), other.approvedRequest(id));
    return "paid";
  });
  await f.review.approve(id, shown(f.review, id));
  const read = { id, tool: "example_pay", args };
  expect(during).toEqual([
    { channel, request: id },
    { ...read, state: "approved" },
    undefined,
  ]);
  // Never as cut off, not even right after the Yes.
  expect([...states]).toEqual(["approved", "done"]);
  // Only while it runs: a second look is not a second Yes.
  expect(mine.approvedRequest(id)).toEqual({ ...read, state: "done" });
  expect(mine.pendingRequests()).toEqual([]);
  expect(other.approvedRequest(id)).toBeUndefined();
  expect(posing.approvedRequest(id)).toBeUndefined();

  const { requestId: no } = await f.call({ ...args, amount: 6 });
  await f.review.answer(no, "denied");
  expect(mine.approvedRequest(no)).toBeUndefined();
});

it("tells the plugin whether its approved call failed or was cut off", async () => {
  const f = await asking();
  const mine = f.plugin.agents as AgentsService;
  const { requestId: failed } = await f.call({ to: "ada", amount: 5 });
  f.pay.mockRejectedValueOnce(new Error("declined"));
  await f.review.approve(failed, shown(f.review, failed));
  expect(mine.approvedRequest(failed)?.state).toBe("failed");

  const { requestId: cut } = await f.call({ to: "ada", amount: 6 });
  let during: string | undefined;
  f.pay.mockImplementationOnce(async ({ publish }: BuzzClient) => {
    f.connect(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    f.connect(true);
    during = mine.approvedRequest(cut)?.state;
    // The new connection refuses it, so nobody knows what the call did.
    await publish({ kind: 9, content: "Paid", tags: [["h", channel]] });
    return "paid";
  });
  /** What a plugin that reads on each notice has. */
  let read: string | undefined;
  mine.subscribe(() => {
    read = mine.approvedRequest(cut)?.state;
  });
  await f.review.approve(cut, shown(f.review, cut));
  expect(during).toBe("approved");
  expect(read).toBe("unknown");
});

it("tells a plugin what the owner answered in another window", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const f = await asking();
  const mine = f.plugin.agents as AgentsService;
  const { requestId: no } = await f.call({ to: "ada", amount: 5 });
  const { requestId: yes } = await f.call({ to: "ada", amount: 6 });
  /** What a plugin that reads on each notice has. */
  let read: unknown[] = [];
  mine.subscribe(() => {
    read = [mine.pendingRequests().length, mine.approvedRequest(yes)?.state];
  });
  const other = createToolRequests(f.storage);
  await other.ready;
  await other.answer(no, "denied");
  await other.approve(yes, shown(other, yes), async () => "paid");
  await vi.advanceTimersByTimeAsync(6_000);
  await vi.waitFor(() => expect(read).toEqual([0, "done"]));
  expect(mine.approvedRequest(no)).toBeUndefined();
});

it("lets a plugin read a request only while its owner is signed in", async () => {
  const f = await asking();
  const mine = f.plugin.agents as AgentsService;
  const snapshot = f.communities.snapshot();
  const signIn = (as: string) => {
    vi.spyOn(f.communities, "snapshot").mockReturnValue({
      ...snapshot,
      viewer: as,
    });
    f.select(snapshot.selected);
  };
  const { requestId: done } = await f.call({ to: "ada", amount: 5 });
  await f.review.approve(done, shown(f.review, done));
  const { requestId: open } = await f.call({ to: "ada", amount: 6 });
  /** What a plugin that reads on each notice has. */
  let read: unknown[] = [];
  mine.subscribe(() => {
    read = [mine.approvedRequest(done)?.id, mine.pendingRequests().length];
  });
  signIn("9".repeat(64));
  await vi.waitFor(() => expect(read).toEqual([undefined, 0]));
  signIn(viewer);
  await vi.waitFor(() => expect(read).toEqual([done, 1]));
  expect(mine.pendingRequests()[0]?.id).toBe(open);
});

it("tells the agent No or the change asked for, and runs nothing", async () => {
  const f = await asking();
  const first = await f.call({ to: "ada@example.org", amount: 5 });
  const second = await f.call({ to: "ada@example.org", amount: 7 });
  await f.review.answer(first.requestId, "denied");
  await f.review.answer(second.requestId, "changed", "Split it in two");
  await vi.waitFor(() => expect(f.run).toHaveBeenCalledTimes(3));
  const told = f.run.mock.calls
    .slice(1)
    .map(([{ trigger }]) => (trigger.type === "plugin" ? trigger.text : ""));
  expect(told[0]).toContain(first.requestId);
  expect(f.review.get(first.requestId)?.state).toBe("denied");
  expect(told[1]).toContain("Split it in two");
  expect(f.pay).not.toHaveBeenCalled();
});

it("keeps an answer until a turn takes it, also over a restart, and then tells it once", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const setup = {
    storage: memoryStorage(),
    identities: [echo],
    supportsGuardedWake: true as const,
  };
  const before = await asking(setup);
  const { requestId } = await before.call({ to: "ada", amount: 5 });
  // Another turn keeps the agent busy, so the answer waits in its queue.
  before.run.mockImplementation(({ workingUntil }) =>
    workingUntil(new Promise(() => {})),
  );
  before.plugin.agents.wake(bot, { channel, text: "Take your time" });
  await vi.waitFor(() => expect(before.run).toHaveBeenCalledTimes(2));
  await before.review.answer(requestId, "denied");
  await vi.advanceTimersByTimeAsync(6_000);
  expect(before.review.get(requestId)?.delivered).toBeUndefined();

  // The app starts again. The first turn told fails before its harness has it.
  const after = await asking(setup);
  const told = () =>
    after.run.mock.calls.filter(([{ trigger }]) =>
      JSON.stringify(trigger).includes(requestId),
    ).length;
  after.run.mockImplementationOnce(() => {
    throw new Error("The harness did not start");
  });
  after.run.mockImplementation(({ accepted }) => accepted?.());
  await vi.advanceTimersByTimeAsync(6_000);
  await vi.waitFor(() => expect(told()).toBe(1));
  expect(after.review.get(requestId)?.delivered).toBeUndefined();
  // It is told again, but not at every tick.
  await vi.advanceTimersByTimeAsync(20_000);
  expect(told()).toBe(1);
  await vi.advanceTimersByTimeAsync(50_000);
  await vi.waitFor(() => expect(told()).toBe(2));
  expect(after.review.get(requestId)?.delivered).toBe(true);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(told()).toBe(2);
});

it("tells the agent an answer its owner gave in another window", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const f = await asking();
  const { requestId } = await f.call({ to: "ada", amount: 5 });
  const other = createToolRequests(f.storage);
  await other.ready;
  await other.answer(requestId, "changed", "Split it in two");
  await vi.advanceTimersByTimeAsync(6_000);
  await vi.waitFor(() => expect(f.run).toHaveBeenCalledTimes(2));
  expect(f.run.mock.calls[1]?.[0].trigger).toMatchObject({
    text: expect.stringContaining("Split it in two"),
  });
  // Nothing changes after that, so nobody is told that something did.
  const heard = vi.fn();
  f.review.subscribe(heard);
  const drawn = f.review.get(requestId);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(f.review.get(requestId)).toBe(drawn);
  expect(f.run).toHaveBeenCalledTimes(2);
});

it("answers, asks and changes nothing while native agent storage is unavailable", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  // Copies an earlier start left: native storage may hold their answers.
  const local = memoryStorage();
  const earlier = createToolRequests(local);
  const waiting = await earlier.ask(asked, posted);
  const cut = await earlier.ask({ ...asked, arguments: "1" }, posted);
  const untold = await earlier.ask({ ...asked, arguments: "2" }, posted);
  void earlier.approve(cut.id, requestHash(cut), () => new Promise(() => {}));
  await vi.waitFor(() => expect(earlier.get(cut.id)?.state).toBe("approved"));
  await earlier.answer(untold.id, "denied");

  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const storage = await loadAgentStorage(local, {
    load: async () => {
      throw new Error("denied");
    },
    set: async () => {},
  });
  error.mockRestore();
  const f = await asking({ storage, identities: [echo] });
  vi.stubGlobal("isTauri", true);
  const saved = await local.scan(TOOL_REQUEST_PREFIX);
  const { review } = f;
  await vi.waitFor(() => expect(review.get(waiting.id)).toBeDefined());
  expect(review.blocked(waiting)).toMatch(/restart/i);
  // Also for a request that only native storage holds.
  expect(review.blocked()).toMatch(/restart/i);
  await expect(
    review.approve(waiting.id, requestHash(waiting)),
  ).rejects.toThrow(/restart/i);
  await expect(f.call({ to: "ada", amount: 7 })).rejects.toThrow(/restart/i);
  // Nor does a No count, which native storage may hold a Yes against.
  const started = reviewOf((await setup({ storage, identities: [echo] })).ctx);
  await vi.waitFor(() => expect(started.get(waiting.id)).toBeDefined());
  await expect(started.answer(waiting.id, "denied")).rejects.toThrow(
    /storage/i,
  );
  await vi.advanceTimersByTimeAsync(11_000);
  expect(f.pay).not.toHaveBeenCalled();
  expect(review.get(waiting.id)?.state).toBe("pending");
  expect(await local.scan(TOOL_REQUEST_PREFIX)).toEqual(saved);
});

it("asks only in a conversation the agent's owner can read", async () => {
  const f = await asking();
  const requests = createToolRequests(f.storage);
  const refused = async (id: string, why: RegExp) => {
    const cards = f.native.publish.mock.calls.length;
    await expect(
      f.call({ to: "ada", amount: 5 }, { channel: id }),
    ).rejects.toThrow(why);
    expect(f.native.publish).toHaveBeenCalledTimes(cards);
    await requests.refresh();
    expect(requests.snapshot().filter((r) => r.channel === id)).toEqual([]);
  };
  const hidden = /conversation/;
  // A DM only the agent is in, which the owner's own list lacks.
  await refused("agents-dm", hidden);
  f.confirm("team", [bot, other]);
  await refused("team", hidden);
  // The owner was removed, though the roster still names them.
  const { get } = f.session.channels;
  Object.assign(f.session.channels, {
    get: (id: string) =>
      id === "left"
        ? {
            id,
            name: id,
            members: [viewer, bot],
            viewerMembership: { pubkey: viewer, joined: false },
          }
        : get?.(id),
  });
  await refused("left", hidden);
  // Known only from disk: the owner may have left since.
  await refused("saved", /try again/i);
  // A public one is open to the owner, who need not be in it.
  await f.call({ to: "ada", amount: 5 }, { channel: plaza });

  // An agent connected as itself has channels its owner is not in.
  const fake = fakeRelay("https://relay.example.test");
  fake.signIn(bot);
  const { session, scope } = fake.relay.snapshot();
  connectAgent(
    f.service,
    { key: bot, owner: viewer, pubkey: bot },
    {
      session,
      scope: scope ?? "",
      relay: fake.relay,
      origin: "https://relay.example.test",
    },
  );
  fake.confirm("team", [bot, other]);
  await refused("team", hidden);
  fake.confirm("team", [bot, other, viewer]);
  await f.call({ to: "ada", amount: 5 }, { channel: "team" });
});

it("does not run a request whose tool is gone or belongs to another plugin", async () => {
  const f = await asking({ pluginActive: () => active });
  const { requestId } = await f.call({ to: "ada@example.org", amount: 5 });
  const request = f.review.get(requestId);
  if (!request) throw new Error("Expected a request");
  /** Whether Yes is off on a card that renders on each notice. */
  let off = !!f.review.blocked(request);
  f.review.subscribe(() => {
    off = !!f.review.blocked(request);
  });
  expect(off).toBe(false);
  active = false;
  f.settleStartup();
  expect(off).toBe(true);
  await expect(
    f.review.approve(requestId, shown(f.review, requestId)),
  ).rejects.toThrow("example_pay");
  expect(f.pay).not.toHaveBeenCalled();
  // Still open: turning the plugin back on lets the owner answer.
  expect(f.review.get(requestId)?.state).toBe("pending");
  active = true;
  f.settleStartup();
  await vi.waitFor(() => expect(off).toBe(false));
  // So does the agent coming back.
  f.connect(false);
  expect(off).toBe(true);
  f.connect(true);
  await vi.waitFor(() => expect(off).toBe(false));
});
let active = true;

it("refuses a tool that asks first where nobody can be asked", async () => {
  const f = await asking();
  // A plugin's own handle is not the agent's run: it cannot file requests.
  const handle = f.plugin.agents.handle(bot);
  if (!handle) throw new Error("Expected a running agent");
  const plain = appClient(handle, {
    read: vi.fn(),
    memories: async () => ({ entries: [], partial: false }),
  });
  await expect(
    callSessionTool(
      plain,
      { channel },
      "example_pay",
      { to: "ada@example.org", amount: 5 },
      f.service.tools(),
    ),
  ).rejects.toThrow("owner");
  // Nor without a conversation to ask in.
  await expect(
    callSessionTool(
      f.client,
      {},
      "example_pay",
      { to: "ada@example.org", amount: 5 },
      f.service.tools(),
    ),
  ).rejects.toThrow("conversation");
  expect(f.pay).not.toHaveBeenCalled();
  expect(() =>
    f.plugin.agents.addTool({
      name: "example_post",
      description: "Post.",
      inputSchema: { type: "object" },
      hosted: true,
      askOwner: () => ({ question: "Post?" }),
      call: async () => "posted",
    }),
  ).toThrow("askOwner");
});
