import { expect, it } from "vitest";
import { sessionHint, sessionTools } from "../../buzz-mcp/session-tools";
import {
  buzzToolAllowed,
  classifiedBuzzTool,
  toolPolicyKey,
  toolPreset,
} from "./tool-access";

const BUILDER = { toolPreset: "builder" };
const REVIEWER = { toolPreset: "reviewer" };
const PLUGINS = [
  { name: "docs_read", effect: "read" as const },
  { name: "chat_post", effect: "message" as const },
  { name: "tasks_update", effect: "coordinate" as const },
  { name: "apps_deploy" },
];

it("offers every tool by default and keeps existing session fingerprints", () => {
  expect(toolPreset(undefined)).toBe("coder");
  expect(toolPreset({ toolPreset: "unknown" })).toBe("coder");
  expect(toolPolicyKey({})).toBe("");
  expect(toolPolicyKey(REVIEWER)).toBe("reviewer");
  for (const name of ["settings_set", "tasks_update", "apps_deploy"])
    expect(buzzToolAllowed(name, {}, PLUGINS)).toBe(true);
});

it.each([
  ["read", true, true],
  ["send", true, true],
  ["notes_set", true, false],
  ["canvas_set", true, false],
  ["mem_set", false, false],
  ["channel_create", false, false],
  ["settings_set", false, false],
  ["docs_read", true, true],
  ["chat_post", true, true],
  ["tasks_update", false, false],
  ["apps_deploy", false, false],
] as const)("%s: Builder %s, Reviewer %s", (name, builder, reviewer) => {
  expect(buzzToolAllowed(name, BUILDER, PLUGINS)).toBe(builder);
  expect(buzzToolAllowed(name, REVIEWER, PLUGINS)).toBe(reviewer);
});

it("classifies every built-in Buzz tool explicitly", () => {
  expect(
    sessionTools()
      .map((tool) => tool.name)
      .filter((name) => !classifiedBuzzTool(name)),
  ).toEqual([]);
});

it("lists and hints only the tools a role is offered", () => {
  const names = sessionTools(PLUGINS as never, REVIEWER).map((t) => t.name);
  expect(names).toEqual(expect.arrayContaining(["send", "docs_read"]));
  expect(names).not.toEqual(
    expect.arrayContaining(["interest_set", "apps_deploy"]),
  );
  expect(sessionHint(PLUGINS as never, REVIEWER)).not.toContain("interest_set");
  expect(sessionHint(PLUGINS as never, REVIEWER)).not.toContain(
    "requests your owner confirms",
  );
  expect(sessionHint(PLUGINS as never)).toContain("interest_set");
});
