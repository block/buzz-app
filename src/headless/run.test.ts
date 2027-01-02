// @vitest-environment node
import { expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  changed: undefined as (() => void) | undefined,
  refresh: vi.fn(async () => {}),
  locks: 0,
  busy: false,
  silentRelay: false,
  ready: Promise.resolve() as Promise<unknown>,
  removed: new Map<string, () => Promise<void>>(),
  retire: vi.fn(async (_pubkey: string): Promise<boolean> => true),
  forget: vi.fn(async (_pubkey: string, _tool: string) => {}),
  owed: vi.fn(async (_root: string) => {}),
  disposed: [] as string[],
  adopt: vi.fn((_pubkeys: readonly string[]) => {}),
  refused: false,
  relayFails: false,
  list: vi.fn(async () => [
    {
      pubkey: "b".repeat(64),
      name: "Pi",
      tool: "pi",
      auth: ["auth", "a".repeat(64), "", ""],
    },
  ]),
}));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  readFile: async () => "key",
}));
vi.mock("./agent-store", () => {
  class StoreLocked extends Error {}
  return {
    StoreLocked,
    AgentStore: class {
      lock = async () => {
        if (hoisted.busy) throw new StoreLocked();
        hoisted.locks++;
        return async () => {};
      };
      recover = async () => {};
      retire = hoisted.retire;
      list = hoisted.list;
    },
  };
});
vi.mock("./agent-control", () => ({ secretOf: () => "s" }));
vi.mock("./agent-signer", () => ({ agentSigner: () => ({}) }));
vi.mock("./archive-watch", () => ({
  watchArchive: (
    _archives: unknown,
    pubkey: string,
    removed: () => Promise<void>,
  ) => {
    hoisted.removed.set(pubkey, removed);
    return () => {};
  },
}));
vi.mock("./history", () => ({
  forgetClosedPi: hoisted.forget,
  forgetOwedPi: hoisted.owed,
}));
vi.mock("./attention-storage", () => ({
  attentionOnRelay: async () => {
    if (hoisted.relayFails) {
      hoisted.relayFails = false;
      throw new Error("relay down");
    }
    return { supported: true, kept: [] };
  },
}));
vi.mock("./decisions", () => ({ hostDecisions: () => undefined }));
vi.mock("./file-storage", () => ({ fileStorage: () => ({}) }));
vi.mock("./file-store", () => ({ fileStore: () => ({}) }));
vi.mock("./native", () => ({
  headlessNative: () => ({ memoryListing: () => undefined }),
}));
vi.mock("./config-reader", () => ({
  readConfig: (input: { changed: () => void }) => {
    hoisted.changed = input.changed;
    return { ready: hoisted.ready, binding: () => ({}), stop: () => {} };
  },
}));
vi.mock("../features/agents/auto-resume", () => ({
  syncHostAutoResumes: async () => false,
}));
vi.mock("../features/agents/service", () => ({
  AgentsService: class {
    refresh = hoisted.refresh;
    types = () => [];
    headlessConfig = () => ({
      home: () => "",
      store: {},
      setTeams: () => {},
      adopt: hoisted.adopt,
    });
  },
  agentRestartControls: () => ({ stopping: () => {} }),
  connectAgent: () => () => {},
}));
const connect = vi.hoisted(() => vi.fn());
vi.mock("./agent-connection", () => ({
  relayInfo: (_relay: string, signal: AbortSignal) =>
    hoisted.silentRelay
      ? new Promise((_, fail) =>
          signal.addEventListener("abort", () => fail(signal.reason)),
        )
      : Promise.resolve({}),
  connectAgent: async () => {
    connect();
    if (hoisted.refused) throw new Error("refused");
    return {
      session: { archives: {} },
      origin: "https://relay.test",
      dispose: async () => {
        hoisted.disposed.push("agent");
      },
    };
  },
}));
for (const harness of ["goose", "codex", "claude-code", "pi"])
  vi.doMock(`../bundled/${harness}`, () => ({ inject: [], apply: () => {} }));

it("test_a_rejected_refresh_after_a_binding_change_is_logged_and_the_host_runs_on", async () => {
  const { run } = await import("./run");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  process.env.BUZZ_RELAY_URL = "wss://relay.test";
  const running = run("/nowhere");
  let ended = false;
  void running.then(() => (ended = true));
  await vi.waitFor(() => expect(hoisted.changed).toBeDefined());
  const error = new Error("bad row");
  hoisted.refresh.mockRejectedValueOnce(error);
  hoisted.changed?.();
  await vi.waitFor(() =>
    expect(warn).toHaveBeenCalledWith(
      "The agents list was not refreshed",
      error,
    ),
  );
  expect(ended).toBe(false);
  process.emit("SIGTERM");
  await running;
});

it("test_a_host_with_no_agents_stays_up_and_starts_the_first_pairing_without_holding_the_lock", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { run } = await import("./run");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  process.env.BUZZ_RELAY_URL = "wss://relay.test";
  const pairedAgents = await hoisted.list();
  hoisted.list.mockResolvedValue([]);
  hoisted.locks = 0;
  connect.mockClear();
  const running = run("/nowhere");
  await vi.waitFor(() =>
    expect(log).toHaveBeenCalledWith(
      "No agents on this host yet: run `pair`, and they start here",
    ),
  );
  await vi.advanceTimersByTimeAsync(3000);
  // Waiting checks the store without its lock, so `pair` can take it.
  expect(hoisted.locks).toBe(1);
  expect(connect).not.toHaveBeenCalled();
  hoisted.list.mockResolvedValue(pairedAgents);
  await vi.advanceTimersByTimeAsync(1000);
  vi.useRealTimers();
  await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
  expect(hoisted.locks).toBe(2);
  process.emit("SIGTERM");
  await running;
});

it("test_sigterm_stops_a_host_waiting_for_its_first_pairing_at_once", async () => {
  const { run } = await import("./run");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  process.env.BUZZ_RELAY_URL = "wss://relay.test";
  hoisted.list.mockResolvedValue([]);
  connect.mockClear();
  hoisted.owed.mockClear();
  const running = run("/nowhere");
  await vi.waitFor(() =>
    expect(log).toHaveBeenCalledWith(
      "No agents on this host yet: run `pair`, and they start here",
    ),
  );
  // Owed Pi cleanup never waits for a first agent.
  expect(hoisted.owed).toHaveBeenCalledWith("/nowhere");
  process.emit("SIGTERM");
  await running;
  expect(connect).not.toHaveBeenCalled();
});

it("test_sigterm_stops_a_host_waiting_for_a_pair_that_holds_the_lock", async () => {
  const { run } = await import("./run");
  process.env.BUZZ_RELAY_URL = "wss://relay.test";
  hoisted.busy = true;
  connect.mockClear();
  const running = run("/nowhere");
  await new Promise((done) => setTimeout(done, 50));
  process.emit("SIGTERM");
  await running;
  hoisted.busy = false;
  expect(connect).not.toHaveBeenCalled();
});

it("test_sigterm_stops_a_host_whose_agents_are_still_connecting", async () => {
  const { run } = await import("./run");
  vi.spyOn(console, "log").mockImplementation(() => {});
  process.env.BUZZ_RELAY_URL = "wss://relay.test";
  hoisted.list.mockResolvedValue([
    {
      pubkey: "b".repeat(64),
      name: "Pi",
      tool: "pi",
      auth: ["auth", "a".repeat(64), "", ""],
    },
  ]);
  // Its first config never comes, as a slow relay's may not for 30s.
  hoisted.ready = new Promise(() => {});
  connect.mockClear();
  const running = run("/nowhere");
  await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
  process.emit("SIGTERM");
  await running;
  hoisted.ready = Promise.resolve();
});

it("test_sigterm_stops_a_host_whose_relay_never_answers_discovery", async () => {
  const { run } = await import("./run");
  vi.spyOn(console, "log").mockImplementation(() => {});
  process.env.BUZZ_RELAY_URL = "wss://relay.test";
  hoisted.silentRelay = true;
  connect.mockClear();
  const running = run("/nowhere");
  await new Promise((done) => setTimeout(done, 50));
  process.emit("SIGTERM");
  await running;
  hoisted.silentRelay = false;
  expect(connect).not.toHaveBeenCalled();
});

const two = [
  {
    pubkey: "b".repeat(64),
    name: "Lime",
    tool: "buzz.pi/pi",
    auth: ["auth", "a".repeat(64), "", ""],
  },
  {
    pubkey: "d".repeat(64),
    name: "Fig",
    tool: "buzz.pi/pi",
    auth: ["auth", "a".repeat(64), "", ""],
  },
];

const lime = two[0] as (typeof two)[number];

async function removeOneOfTwo(retire: () => Promise<boolean>) {
  const { run } = await import("./run");
  vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  process.env.BUZZ_RELAY_URL = "wss://relay.test";
  hoisted.list.mockResolvedValue(two);
  hoisted.removed.clear();
  hoisted.disposed.length = 0;
  hoisted.forget.mockClear();
  hoisted.retire.mockImplementation(retire);
  const running = run("/nowhere");
  let ended = false;
  void running.then(() => (ended = true));
  await vi.waitFor(() => expect(hoisted.removed.size).toBe(2));
  await hoisted.removed.get(lime.pubkey)?.();
  expect(ended).toBe(false);
  // The removed agent stopped and its survivor keeps running.
  expect(hoisted.disposed).toHaveLength(1);
  return { running, error };
}

it("test_an_agent_remove_already_deleted_stops_and_the_host_stays_up", async () => {
  const { running } = await removeOneOfTwo(async () => false);
  expect(hoisted.forget).toHaveBeenCalledWith(
    "/nowhere",
    lime.pubkey,
    "buzz.pi/pi",
  );
  process.emit("SIGTERM");
  await running;
  expect(hoisted.disposed).toHaveLength(2);
});

it("test_an_agent_whose_removal_mark_fails_still_stops_and_the_host_stays_up", async () => {
  const { running, error } = await removeOneOfTwo(async () => {
    throw Object.assign(new Error("denied"), { code: "EACCES" });
  });
  expect(error).toHaveBeenCalledWith(
    "Lime could not be marked removed: Error: denied",
  );
  expect(hoisted.forget).not.toHaveBeenCalled();
  process.emit("SIGTERM");
  await running;
});

const late = {
  pubkey: "f".repeat(64),
  name: "Late",
  tool: "buzz.pi/pi",
  auth: ["auth", "a".repeat(64), "", ""],
};

/** A host running Lime, then Late paired beside it. */
async function pairLate(beforeLate = () => {}, started = 1) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { run } = await import("./run");
  vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  process.env.BUZZ_RELAY_URL = "wss://relay.test";
  hoisted.list.mockResolvedValue([lime]);
  hoisted.removed.clear();
  hoisted.disposed.length = 0;
  hoisted.adopt.mockClear();
  connect.mockClear();
  const running = run("/nowhere");
  await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(started));
  beforeLate();
  hoisted.list.mockResolvedValue([lime, late]);
  await vi.advanceTimersByTimeAsync(1000);
  return { running, error };
}

it("test_an_agent_paired_into_a_running_host_starts_beside_the_others", async () => {
  const { running } = await pairLate();
  vi.useRealTimers();
  await vi.waitFor(() => expect(hoisted.removed.size).toBe(2));
  expect(hoisted.adopt).toHaveBeenCalledWith([late.pubkey]);
  // The running agent was never stopped for it.
  expect(hoisted.disposed).toHaveLength(0);
  process.emit("SIGTERM");
  await running;
});

it("test_a_late_agent_that_cannot_connect_is_tried_once", async () => {
  try {
    const { running, error } = await pairLate(() => (hoisted.refused = true));
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "Late could not connect: Error: refused",
      ),
    );
    // Lime's start and Late's one attempt, never another.
    expect(connect).toHaveBeenCalledTimes(2);
    process.emit("SIGTERM");
    await running;
  } finally {
    hoisted.refused = false;
  }
});

it("test_sigterm_stops_a_host_while_a_late_agent_connects", async () => {
  const { running } = await pairLate(
    () => (hoisted.ready = new Promise(() => {})),
  );
  vi.useRealTimers();
  await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
  process.emit("SIGTERM");
  await running;
  hoisted.ready = Promise.resolve();
});

it("test_a_late_agent_starts_while_another_connection_is_still_held", async () => {
  hoisted.ready = new Promise(() => {});
  const { running } = await pairLate(() => {
    hoisted.ready = Promise.resolve();
  }).catch(async (error) => {
    hoisted.ready = Promise.resolve();
    throw error;
  });
  vi.useRealTimers();
  await vi.waitFor(() => expect(hoisted.removed.has(late.pubkey)).toBe(true));
  expect(hoisted.removed.has(lime.pubkey)).toBe(false);
  process.emit("SIGTERM");
  await running;
});

for (const failing of ["toRelay", "refresh"] as const)
  it(`test_a_late_agent_whose_${failing}_fails_once_starts_on_the_next_pass`, async () => {
    const { running, error } = await pairLate(() => {
      if (failing === "toRelay") hoisted.relayFails = true;
      else hoisted.refresh.mockRejectedValueOnce(new Error("refresh failed"));
    });
    await vi.advanceTimersByTimeAsync(2000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(hoisted.removed.has(late.pubkey)).toBe(true));
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("Could not start newly paired agents"),
    );
    // One connection each, and Late adopted on each try.
    expect(connect).toHaveBeenCalledTimes(2);
    process.emit("SIGTERM");
    await running;
  });
