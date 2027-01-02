// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type {
  Agent,
  AgentType,
  RegisteredAgentType,
} from "../../features/agents/service";
import { snapshotUpdate } from "../../features/agents/snapshot-update";
import { approve, DEFAULT_CONFIG, launch } from "./config";
import { apply, PROTECTION_UNAVAILABLE } from "./index";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));

function registered(platform = "MacIntel") {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  let type: AgentType | undefined;
  apply({
    pluginOwner: { id: "buzz.acp", revision: "r1" },
    host: { spawn: vi.fn(), request: vi.fn() },
    agents: {
      register: (registered: AgentType) => {
        type = registered;
      },
      relay: () => undefined,
      subscribe: () => () => undefined,
      snapshot: () => ({ agents: [], running: [] }),
    },
    effect: vi.fn(),
  } as never);
  return type;
}

it("tells the host each agent's session scope", () => {
  const scope = (value: string) =>
    registered()?.sessionControls?.scope({ config: { scope: value } } as never);
  expect(scope("channel")).toBe("channel");
  expect(scope("thread")).toBe("thread");
});

it("offers interrupted mentions for Resume", () => {
  expect(registered()?.resumes).toBe(true);
});

it("registers without protection support, saying why a protected agent doesn't run", () => {
  const type = registered();
  expect(type?.protection).toBeUndefined();
  // So its protection can still be changed, and its type.
  expect(type?.retire).toBeTypeOf("function");
  expect(type?.protectionUnavailable).toBe(PROTECTION_UNAVAILABLE);
});

it.each(["MacIntel", "Linux x86_64", "Win32"])(
  "registers on %s",
  (platform) => {
    expect(registered(platform)?.title).toBe("ACP agent");
  },
);

it("still runs its confirmed command after a file updates its instructions", async () => {
  const config = await approve({ ...DEFAULT_CONFIG, command: "cursor-agent" });
  const { change } = snapshotUpdate(
    { name: "Scout", config, attention: {} } as unknown as Agent,
    registered() as unknown as RegisteredAgentType,
    { name: "Scout", model: "", instructions: "Scout on." },
    "Scout on.",
  );
  expect(change.config).toMatchObject({ instructions: "Scout on." });
  expect(await launch(change.config)).toHaveProperty("launch");
});
