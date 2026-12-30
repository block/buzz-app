// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { AgentType } from "../../features/agents/service";
import { apply } from "./index";
import { DEFAULT_CONFIG } from "./runtime";
import { PiSetup } from "./setup";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));

const register = () => {
  let type: AgentType | undefined;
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
  return type as AgentType | undefined;
};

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

it("resumes interrupted mentions only on buzz-agent-host", () => {
  const registered = (headless: boolean) => {
    let type: AgentType | undefined;
    apply({
      agentProtection: { registerModels: vi.fn() },
      pluginOwner: { id: "buzz.pi", revision: "r1" },
      host: { request: vi.fn(), headless },
      agents: {
        register: (registeredType: AgentType) => {
          type = registeredType;
        },
        relay: () => undefined,
      },
      effect: vi.fn(),
    } as never);
    return type?.resumes;
  };
  expect(registered(false)).toBeUndefined();
  expect(registered(true)).toBe(true);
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
