// An agent's record on its relay says which computer runs it: what this
// computer starts, drops and lists by it.
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  type AgentRecordSummary,
  CONSIDERED_PREFIX,
  type ClaimAnswer,
  type Moved,
  type MovesNative,
} from "./agent-moves";
import type { AgentIdentity } from "./native";
import { echo, setup } from "./service-setup";
import { bot, channel, event, steps, viewer } from "./service-testing";
import { memoryStorage } from "./test-fakes";

// The fakes' events are unsigned; catch-up reads only signed ones.
vi.mock("../relay/events", async (original) => ({
  ...(await original<typeof import("../relay/events")>()),
  hasEventProof: () => true,
}));
vi.mock("./relay-removal", async (actual) => ({
  archiveAgent: (await actual<typeof import("./relay-removal")>()).archiveAgent,
  removeAgentFromChannels: vi.fn(async () => {}),
  publishAgentRecord: vi.fn(async () => ({
    head: { created_at: 1, id: crypto.randomUUID() },
  })),
  deleteAgentRecord: vi.fn(async () => {}),
  removeRelayAgent: vi.fn(async () => {}),
}));

beforeEach(() => {
  steps.length = 0;
});
afterEach(() => void vi.useRealTimers());
afterAll(() => {
  for (const level of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});

const mention = (id: string, created_at = 100) =>
  event(id, {
    pubkey: viewer,
    created_at,
    tags: [
      ["h", channel],
      ["p", bot],
    ],
  });
const listing = event("listing", {
  pubkey: viewer,
  kind: 30177,
  content: JSON.stringify({ name: "Echo" }),
  tags: [
    ["d", bot],
    ["runtime", "example/echo"],
  ],
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

/** The service where the relay keeps Echo's record, in `state`. */
async function recorded(
  state: AgentRecordSummary["state"],
  options: Parameters<typeof setup>[0] = {},
) {
  const identities: AgentIdentity[] = state === "here" ? [{ ...echo }] : [];
  const relay = {
    record: {
      pubkey: bot,
      revision: "r1",
      state,
      computer: "Laptop",
      ready: true,
      kept: false,
    } as AgentRecordSummary,
  };
  const moves = {
    records: vi.fn(async (community: string) => ({
      supported: true,
      records: community.includes("relay.example") ? [relay.record] : [],
    })),
    moveHere: vi.fn(async (): Promise<Moved> => {
      relay.record = { ...relay.record, state: "here" };
      identities.push({ ...echo });
      return {
        status: "here",
        pubkey: bot,
        since: Math.floor(Date.now() / 1000) - 30,
        signedIn: true,
      };
    }),
    resumeMoves: vi.fn(async () => []),
    moveAway: vi.fn(async () => {
      relay.record = { ...relay.record, state: "elsewhere" };
      identities.splice(0);
      return true;
    }),
    forgetMoved: vi.fn(async () => {}),
    recordReady: vi.fn(async () => {}),
    recordDeleted: vi.fn(async () => void steps.push("record deleted")),
  } satisfies MovesNative;
  const ready = await setup({
    identities,
    listed: [listing],
    ...options,
    extend: ({ native, ...rest }) => {
      Object.assign(native, { moves });
      options.extend?.({ native, ...rest });
    },
  });
  await vi.waitFor(() =>
    expect(ready.service.moves?.record(bot)).toBeDefined(),
  );
  const claim = vi.mocked<
    (pubkey: string, revision?: number, maxAge?: number) => Promise<ClaimAnswer>
  >(ready.native.claim);
  return { ...ready, moves, relay, claim };
}

it("reads where the agent runs before each turn, and not while it is idle", async () => {
  const { run, emit, claim } = await recorded("here");
  await settle();
  expect(claim.mock.calls.filter(([, , age]) => age !== undefined)).toEqual([]);
  for (const id of ["1", "2"]) {
    claim.mockClear();
    run.mockClear();
    emit({ events: [mention(id)], channelId: channel });
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(claim).toHaveBeenCalledWith(bot, 0, 0);
  }
});

it("drops waiting work and takes the agent off the list once it runs elsewhere", async () => {
  const { service, run, emit, claim, moves } = await recorded("here");
  claim.mockResolvedValue({ elsewhere: "Laptop" });
  emit({ events: [mention("1")], channelId: channel });
  await vi.waitFor(() =>
    expect(service.find(bot)).toMatchObject({ place: "elsewhere" }),
  );
  expect(moves.moveAway).toHaveBeenCalledOnce();
  await settle();
  expect(run).not.toHaveBeenCalled();
});

it("keeps waiting work while it can't tell where the agent runs", async () => {
  const { service, run, emit, claim, moves } = await recorded("here");
  claim.mockRejectedValue(new Error("offline"));
  emit({ events: [mention("1")], channelId: channel });
  await vi.waitFor(() => expect(claim).toHaveBeenCalledWith(bot, 0, 0));
  await settle();
  expect(run).not.toHaveBeenCalled();
  claim.mockResolvedValue(true);
  emit({ events: [mention("2")], channelId: channel });
  await vi.waitFor(() =>
    expect(
      run.mock.calls.flatMap(([{ trigger }]) =>
        trigger.type === "mention" ? [trigger.event.id[0]] : [],
      ),
    ).toEqual(["1", "2"]),
  );
  expect(moves.moveAway).not.toHaveBeenCalled();
  expect(service.find(bot)?.place).toBe("here");
});

it("says on the relay that the agent is deleted before removing anything here, and stops if it can't", async () => {
  const { service, moves } = await recorded("here");
  moves.recordDeleted.mockRejectedValueOnce(new Error("offline"));
  await expect(service.remove(bot)).rejects.toThrow("Couldn't finish deleting");
  expect(steps).toEqual(["stop"]);
  await service.remove(bot);
  expect(steps.indexOf("record deleted")).toBeGreaterThan(0);
  expect(steps.indexOf("record deleted")).toBeLessThan(steps.indexOf("key"));
});

it("adds an agent moved here to its other communities once, and not where it was archived", async () => {
  const storage = memoryStorage();
  storage.setItem(CONSIDERED_PREFIX + bot, '["https://relay.example.test"]');
  const { native, second, select } = await recorded("here", { storage });
  second.listed.push(listing);
  second.archives.archived.add(bot);
  select(second.origin);
  await settle();
  expect(native.join).not.toHaveBeenCalled();
  second.archives.archived.delete(bot);
  second.connect(false);
  second.connect(true);
  await vi.waitFor(() => expect(native.join).toHaveBeenCalledOnce());
  await settle();
  // The fake adds no row, as if the owner had removed it from this device.
  second.connect(false);
  second.connect(true);
  await settle();
  expect(native.join).toHaveBeenCalledOnce();
});

it("does not add an agent that never moved to a community it isn't in here", async () => {
  const { native, second, select } = await recorded("here");
  second.listed.push(listing);
  select(second.origin);
  await settle();
  expect(native.join).not.toHaveBeenCalled();
});

it("does not read the agents again for each claim of a relay it can't reach", async () => {
  const { native, emit, claim } = await recorded("here");
  await settle();
  claim.mockRejectedValue(new Error("offline"));
  native.list.mockClear();
  emit({ events: [mention("1")], channelId: channel });
  await vi.waitFor(() => expect(claim).toHaveBeenCalledWith(bot, 0, 0));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(native.list.mock.calls.length).toBeLessThanOrEqual(1);
});

it("opens no voice call for an agent that runs elsewhere", async () => {
  const voice = vi.fn(async () => ({ input() {}, close() {} }));
  const { service, claim } = await recorded("here", { voice });
  await settle();
  const agent = service.find(bot);
  const open = service.types().find(({ key }) => key === agent?.type)?.voice;
  if (!agent || !open) throw new Error("Missing agent");
  const seat = {
    agent,
    signal: new AbortController().signal,
    conversation: { channelId: channel },
  } as unknown as Parameters<typeof open>[0];
  await open(seat);
  expect(voice).toHaveBeenCalledOnce();
  expect(claim).toHaveBeenLastCalledWith(bot, 0, 0);
  claim.mockResolvedValue({ elsewhere: "Laptop" });
  await expect(open(seat)).rejects.toThrow("no longer running");
  expect(voice).toHaveBeenCalledOnce();
});

it("keeps an agent that moved away on its teams, and takes a deleted one off", async () => {
  const { service, claim, emit } = await recorded("here");
  await service.saveTeam({ name: "Crew", instructions: "", members: [bot] });
  claim.mockResolvedValue({ elsewhere: "Laptop" });
  emit({ events: [mention("1")], channelId: channel });
  await vi.waitFor(() =>
    expect(service.find(bot)).toMatchObject({ place: "elsewhere" }),
  );
  expect(service.snapshot().teams[0]?.members).toEqual([bot]);

  const other = await recorded("here");
  await other.service.saveTeam({
    name: "Crew",
    instructions: "",
    members: [bot],
  });
  await other.service.remove(bot);
  expect(other.service.snapshot().teams[0]?.members).toEqual([]);
});

it("moves an agent here and answers what came after the move, not before it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const now = Math.floor(Date.now() / 1000);
  const { service, run, emit } = await recorded("elsewhere", {
    history: [mention("1", now - 300), mention("2", now - 10)],
  });
  (
    service as unknown as { communityConfigs: Map<string, unknown> }
  ).communityConfigs.set("https://relay.example.test", {
    saved: async () => true,
    attach: async () => {},
    binding: () => ({}),
    agentSync: () => undefined,
  });
  const check = await service.moves?.check(bot);
  expect(check).toEqual({
    revision: "r1",
    computer: "Laptop",
    attentionStays: false,
  });
  expect(await service.moves?.moveHere(bot, "r1")).toBe("here");
  emit({ events: [mention("3", now - 200)], channelId: channel, replay: true });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(
    run.mock.calls.map(
      ([{ trigger }]) => trigger.type === "mention" && trigger.event.id[0],
    ),
  ).toEqual(["2"]);
});
