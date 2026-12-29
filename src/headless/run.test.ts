// @vitest-environment node
import { expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  changed: undefined as (() => void) | undefined,
  refresh: vi.fn(async () => {}),
  locks: 0,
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
vi.mock("./agent-store", () => ({
  StoreLocked: class extends Error {},
  AgentStore: class {
    lock = async () => {
      hoisted.locks++;
      return async () => {};
    };
    recover = async () => {};
    list = hoisted.list;
  },
}));
vi.mock("./agent-control", () => ({ secretOf: () => "s" }));
vi.mock("./agent-signer", () => ({ agentSigner: () => ({}) }));
vi.mock("./archive-watch", () => ({ watchArchive: () => () => {} }));
vi.mock("./attention-storage", () => ({
  attentionOnRelay: async () => ({ supported: true, kept: [] }),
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
    return { ready: Promise.resolve(), binding: () => ({}), stop: () => {} };
  },
}));
vi.mock("../features/agents/auto-resume", () => ({
  syncHostAutoResumes: async () => false,
}));
vi.mock("../features/agents/service", () => ({
  AgentsService: class {
    refresh = hoisted.refresh;
    types = () => [];
    headlessConfig = () => ({ home: () => "", store: {}, setTeams: () => {} });
  },
  agentRestartControls: () => ({ stopping: () => {} }),
  connectAgent: () => () => {},
}));
const connect = vi.hoisted(() => vi.fn());
vi.mock("./agent-connection", () => ({
  relayInfo: async () => ({}),
  connectAgent: async () => {
    connect();
    return {
      session: { archives: {} },
      origin: "https://relay.test",
      dispose: async () => {},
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
  const running = run("/nowhere");
  await vi.waitFor(() =>
    expect(log).toHaveBeenCalledWith(
      "No agents on this host yet: run `pair`, and they start here",
    ),
  );
  process.emit("SIGTERM");
  await running;
  expect(connect).not.toHaveBeenCalled();
});
