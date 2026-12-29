// @vitest-environment node
import { expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  changed: undefined as (() => void) | undefined,
  refresh: vi.fn(async () => {}),
}));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  readFile: async () => "key",
}));
vi.mock("./agent-store", () => ({
  StoreLocked: class extends Error {},
  AgentStore: class {
    lock = async () => async () => {};
    recover = async () => {};
    list = async () => [
      {
        pubkey: "b".repeat(64),
        name: "Pi",
        tool: "pi",
        auth: ["auth", "a".repeat(64), "", ""],
      },
    ];
  },
}));
vi.mock("./agent-connection", () => ({
  relayInfo: async () => ({}),
  connectAgent: async () => ({
    session: { archives: {} },
    origin: "https://relay.test",
    dispose: async () => {},
  }),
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
  agentRestartControls: () => ({ keepInterrupted: () => {} }),
  connectAgent: () => () => {},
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
