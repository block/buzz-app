import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  type AgentMovesHost,
  type AgentRecordSummary,
  type Moved,
  MoveCoordinator,
} from "./agent-moves";

const origin = "https://relay.example.test";
const bot = "c".repeat(64);
const onLaptop: AgentRecordSummary = {
  pubkey: bot,
  revision: "r1",
  state: "elsewhere",
  computer: "Laptop",
  ready: true,
  kept: false,
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup(first: Partial<AgentRecordSummary> = {}) {
  const relay = { record: { ...onLaptop, ...first } };
  const native = {
    records: vi.fn(async () => ({ supported: true, records: [relay.record] })),
    moveHere: vi.fn(async (): Promise<Moved> => {
      relay.record = { ...relay.record, state: "here", revision: "r2" };
      return { status: "here", pubkey: bot, since: 50, signedIn: true };
    }),
    resumeMoves: vi.fn(async (): Promise<readonly Moved[]> => []),
    moveAway: vi.fn(async () => true),
    forgetMoved: vi.fn(async () => {}),
    recordReady: vi.fn(async (_: string, ready: boolean) => {
      relay.record = { ...relay.record, ready };
    }),
    recordDeleted: vi.fn(async () => {}),
  };
  const host = {
    native,
    origins: () => [origin],
    listed: vi.fn<AgentMovesHost["listed"]>(async () => [
      {
        origin,
        relay: "wss://relay.example.test",
        name: "Echo",
        type: "example/echo",
      },
    ]),
    cannotRun: vi.fn<AgentMovesHost["cannotRun"]>(),
    settingsSaved: vi.fn(async () => true),
    arriving: <T>(_: string, move: () => Promise<T>) => move(),
    arrived: vi.fn(async () => {}),
    departed: vi.fn(async () => {}),
    working: vi.fn(() => false),
    ready: vi.fn<AgentMovesHost["ready"]>(),
    changed: vi.fn(),
  } satisfies AgentMovesHost;
  const moves = new MoveCoordinator(host);
  await moves.sync(origin);
  return { relay, native, host, moves };
}

it("moves an agent here, answering from when it moved", async () => {
  const { native, host, moves } = await setup();
  const { revision, ...check } = await moves.check(bot);
  expect(check).toEqual({ computer: "Laptop", attentionStays: false });
  expect(await moves.moveHere(bot, revision)).toBe("here");
  expect(native.moveHere).toHaveBeenCalledWith(
    expect.objectContaining({
      home: "wss://relay.example.test",
      revision: "r1",
    }),
  );
  expect(host.arrived).toHaveBeenCalledWith(bot, origin, 50, true);
  expect(moves.record(bot)?.state).toBe("here");
});

it("does nothing when the record changed since it was checked", async () => {
  const { relay, native, moves } = await setup();
  const { revision } = await moves.check(bot);
  relay.record = { ...relay.record, revision: "r9", computer: "Desktop" };
  expect(await moves.moveHere(bot, revision)).toBe("changed");
  expect(native.moveHere).not.toHaveBeenCalled();
  expect((await moves.check(bot)).computer).toBe("Desktop");
});

it("refuses a move that would lose the agent's settings, and only warns about its watches", async () => {
  const { native, host, moves } = await setup({ ready: false });
  expect(await moves.check(bot)).toEqual({
    revision: "r1",
    computer: "Laptop",
    attentionStays: true,
  });
  host.settingsSaved.mockResolvedValue(false);
  expect((await moves.check(bot)).blocked).toContain("Open Buzz on Laptop");
  await expect(moves.moveHere(bot, "r1")).rejects.toThrow("on the relay yet");
  expect(native.moveHere).not.toHaveBeenCalled();
});

it.each([
  ["deleted", { state: "deleted" }, "was deleted"],
  ["unreadable", { state: "unreadable" }, "can't read"],
] as const)("refuses to move one that is %s", async (_, patch, reason) => {
  const { moves } = await setup(patch);
  expect((await moves.check(bot)).blocked).toContain(reason);
});

it("finishes a move an earlier run left", async () => {
  const { native, host, moves } = await setup({ state: "here" });
  native.resumeMoves.mockResolvedValueOnce([
    { status: "here", pubkey: bot, since: 70, signedIn: true },
  ]);
  await moves.sync(origin);
  expect(host.arrived).toHaveBeenCalledWith(bot, origin, 70, true);
});

it("takes a moved agent off the list once its turn is done, and retries a failure a minute later", async () => {
  const { native, host, moves } = await setup();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  host.working.mockReturnValueOnce(true);
  moves.away(bot);
  expect(native.moveAway).not.toHaveBeenCalled();

  native.moveAway.mockRejectedValueOnce(new Error("offline"));
  moves.away(bot);
  await vi.advanceTimersByTimeAsync(1);
  moves.away(bot);
  expect(native.moveAway).toHaveBeenCalledOnce();
  expect(host.departed).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(60_000);
  moves.away(bot);
  await vi.advanceTimersByTimeAsync(1);
  expect(host.departed).toHaveBeenCalledWith(bot);
});

it("keeps an agent native finds runs here after all", async () => {
  const { native, host, moves } = await setup({ state: "here" });
  native.moveAway.mockResolvedValue(false);
  moves.away(bot);
  await vi.advanceTimersByTimeAsync(1);
  expect(host.departed).not.toHaveBeenCalled();
});

it("writes `ready` only when it is known and changed", async () => {
  const { native, host, moves } = await setup({ state: "here", ready: false });
  moves.saveReady();
  host.ready.mockReturnValue(false);
  moves.saveReady();
  expect(native.recordReady).not.toHaveBeenCalled();
  host.ready.mockReturnValue(true);
  moves.saveReady();
  moves.saveReady();
  await vi.advanceTimersByTimeAsync(1);
  expect(native.recordReady).toHaveBeenCalledExactlyOnceWith(bot, true);
  // A change soon after waits a minute, then is saved by itself.
  host.ready.mockReturnValue(false);
  moves.saveReady();
  expect(native.recordReady).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(native.recordReady).toHaveBeenLastCalledWith(bot, false);
  expect(native.recordReady).toHaveBeenCalledTimes(2);
});
