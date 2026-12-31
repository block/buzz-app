// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import {
  AUTO_RESUME_KEY,
  AUTO_RESUME_MAX_AGE_SECONDS,
  AUTO_RESUMED_PREFIX,
} from "../../features/agents/auto-resume";
import { writeInterrupted } from "../../features/agents/interrupted";
import { echo, setup } from "../../features/agents/service-setup";
import {
  bot,
  channel,
  event,
  other,
  sibling,
  viewer,
} from "../../features/agents/service-testing";
import { memoryStorage } from "../../features/agents/test-fakes";
import type { RelayEvent } from "../../features/relay/events";
import type { AgentType } from "../../features/agents/service";
import { apply } from "./index";
import { DEFAULT_CONFIG } from "./runtime";
import { PiSetup } from "./setup";

const environment = vi.hoisted(() => ({ desktop: false }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => environment.desktop }));
const proven = vi.hoisted(() => new WeakSet<RelayEvent>());
vi.mock("../../features/relay/events", async (original) => {
  const actual = await original<typeof import("../../features/relay/events")>();
  return {
    ...actual,
    hasEventProof: (event: RelayEvent) =>
      proven.has(event) || actual.hasEventProof(event),
  };
});

const register = () => {
  let type: AgentType | undefined;
  environment.desktop = true;
  try {
    apply({
      agentProtection: { registerModels: vi.fn() },
      pluginOwner: { id: "buzz.pi", revision: "r1" },
      host: { request: vi.fn() },
      agents: {
        register: (registered: AgentType) => {
          type = registered;
        },
        relay: () => undefined,
      },
      effect: vi.fn(),
    } as never);
  } finally {
    environment.desktop = false;
  }
  return type as AgentType | undefined;
};

const mention = (id: string, patch: Partial<RelayEvent> = {}) => {
  const asked = event(id, {
    pubkey: viewer,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ["h", channel],
      ["p", bot],
    ],
    ...patch,
  });
  proven.add(asked);
  return asked;
};

it("continues interrupted Pi mentions for several agents at startup without a new message", async () => {
  const first = mention("1");
  const second = mention("2", {
    tags: [
      ["h", channel],
      ["p", sibling],
    ],
  });
  const storage = memoryStorage();
  storage.setItem(AUTO_RESUME_KEY, "on");
  await writeInterrupted(storage, bot, { [first.id]: channel });
  await writeInterrupted(storage, sibling, { [second.id]: channel });
  const app = await setup({
    identities: [echo, { ...echo, name: "Second", pubkey: sibling }],
    storage,
    history: [first, second],
    resumes: register()?.resumes ?? false,
  });
  await vi.waitFor(() => expect(app.run).toHaveBeenCalledTimes(2));
  expect(app.run.mock.calls.map(([{ trigger }]) => trigger)).toEqual(
    expect.arrayContaining(
      [first, second].map(({ id }) =>
        expect.objectContaining({
          type: "mention",
          resumed: true,
          event: expect.objectContaining({ id }),
        }),
      ),
    ),
  );
  expect(
    app.service
      .snapshot()
      .resumedAutomatically?.map(({ key }) => key)
      .sort(),
  ).toEqual([bot, sibling].sort());
});

it("keeps Pi's interrupted work for Resume or Dismiss while new messages arrive", async () => {
  const old = mention("1");
  const first = mention("2");
  const second = mention("3");
  const storage = memoryStorage();
  await writeInterrupted(storage, bot, { [old.id]: channel });
  const app = await setup({
    identities: [echo],
    storage,
    history: [old],
    resumes: register()?.resumes ?? false,
  });
  await vi.waitFor(() =>
    expect(app.service.snapshot().interrupted).toHaveLength(1),
  );
  app.emit({ events: [first], channelId: channel });
  await vi.waitFor(() => expect(app.run).toHaveBeenCalledOnce());
  expect(app.service.snapshot().interrupted).toHaveLength(1);
  app.service.dismissInterrupted();
  expect(app.service.snapshot().interrupted).toEqual([]);
  app.emit({ events: [second], channelId: channel });
  await vi.waitFor(() => expect(app.run).toHaveBeenCalledTimes(2));
  expect(
    app.run.mock.calls.map(
      ([{ trigger }]) => trigger.type === "mention" && trigger.event.id,
    ),
  ).toEqual([first.id, second.id]);
});

it("asks about ineligible Pi requests while new and eligible mentions run during startup", async () => {
  const old = mention("1");
  const expired = mention("2", {
    created_at: old.created_at - AUTO_RESUME_MAX_AGE_SECONDS - 1,
  });
  const revoked = mention("3", { pubkey: other });
  const eligible = mention("4");
  const newRequest = mention("5");
  const history = [old, expired, revoked, eligible];
  const storage = memoryStorage();
  storage.setItem(AUTO_RESUME_KEY, "on");
  storage.setItem(`${AUTO_RESUMED_PREFIX}${bot}`, JSON.stringify([old.id]));
  await writeInterrupted(
    storage,
    bot,
    Object.fromEntries(history.map(({ id }) => [id, channel])),
  );
  let reading!: () => void;
  const inFlight = new Promise<void>((resolve) => {
    reading = resolve;
  });
  let release!: () => void;
  const pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  const app = await setup({
    identities: [echo],
    storage,
    history,
    resumes: register()?.resumes ?? false,
    extend: ({ session }) => {
      const read = vi.mocked(session.readRemote);
      const normal = read.getMockImplementation();
      read.mockImplementation(async (...args) => {
        if (args[0].some(({ ids }) => ids?.includes(eligible.id))) {
          reading();
          await pause;
        }
        return (await normal?.(...args)) ?? [];
      });
    },
  });
  await inFlight;
  app.emit({ events: [newRequest], channelId: channel });
  await vi.waitFor(() => expect(app.run).toHaveBeenCalledOnce());
  release();
  await vi.waitFor(() => expect(app.run).toHaveBeenCalledTimes(2));
  expect(
    app.run.mock.calls.map(
      ([{ trigger }]) =>
        trigger.type === "mention" && [trigger.event.id, !!trigger.resumed],
    ),
  ).toEqual([
    [newRequest.id, false],
    [eligible.id, true],
  ]);
  const asking = app.service
    .snapshot()
    .interrupted.flatMap((agent) =>
      app.service.interruptedTurns(agent).map(({ id }) => id),
    );
  expect(asking.sort()).toEqual([old.id, expired.id, revoked.id].sort());
});

it("shares a Pi agent's provider and model as the pi runtime and imports them back", () => {
  const type = register();
  expect(type?.skillFolders).toEqual(["~/.agents/skills"]);
  const shared = type?.exportShared?.({
    provider: "anthropic",
    model: "sonnet",
    workspace: "/private",
  });
  expect(shared).toEqual({
    runtime: "pi",
    provider: "anthropic",
    model: "sonnet",
  });
  expect(type?.importShared?.(shared ?? { model: "" })).toMatchObject({
    provider: "anthropic",
    model: "sonnet",
    workspace: "~/.buzz",
  });
  expect(
    type?.importShared?.({ runtime: "codex", model: "x" }),
  ).toBeUndefined();
});

it("waits for a slow provider when a delivered message picked its model", async () => {
  vi.useFakeTimers();
  vi.spyOn(PiSetup.prototype, "providers").mockResolvedValue({
    defaults: { provider: "anthropic", model: "x" },
    providers: ["anthropic", "databricks"].map((id) => ({
      id,
      name: id,
      key: true,
      signsIn: false,
      configured: "key",
    })),
  });
  vi.spyOn(PiSetup.prototype, "models").mockImplementation(async (id) => {
    if (id === "databricks")
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    return [{ id: "x", label: "X", thinking: ["low"] }];
  });
  try {
    const agent = { key: "a", config: DEFAULT_CONFIG } as never;
    const listed = register()?.models?.(agent, "pi:databricks/x");
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await listed)?.models.map((model) => model.id)).toEqual([
      "x",
      "pi:databricks/x",
    ]);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
