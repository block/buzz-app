import { expect, it } from "vitest";
import type { AttentionValue } from "./attention";
import type { Agent, RegisteredAgentType } from "./service";
import { type AttentionEntry, snapshotUpdate } from "./snapshot-update";

const interest = (instructions: string): AttentionValue => ({
  type: "interest",
  instructions,
});
const timer = (interest_id: string, prompt: string): AttentionValue => ({
  type: "timer",
  interest_id,
  prompt,
  enabled: true,
  interval_secs: 3600,
  armed_at: 1,
  max_occurrences: null,
  expires_at: null,
});
const scout = {
  key: "test/scout",
  title: "Scout",
  exportShared: () => ({ runtime: "scout", model: "scout-1" }),
  carry: (config: { instructions: string }) => ({
    instructions: config.instructions,
  }),
  adopt: (carry: { instructions?: string }, config: object) => ({
    ...config,
    instructions: carry.instructions,
  }),
} as unknown as RegisteredAgentType;
const mine = (attention: Record<string, AttentionValue>): Agent => ({
  key: "a".repeat(64),
  pubkey: "a".repeat(64),
  name: "Scout",
  type: "test/scout",
  owner: "f".repeat(64),
  relay: "wss://relay.example",
  place: "here",
  config: { instructions: "Scout ahead." },
  attention: Object.fromEntries(
    Object.entries(attention).map(([slug, value]) => [
      slug,
      { slug, value, modifiedAt: 1 },
    ]),
  ),
  skipped: {},
  timers: {},
  attentionEnabled: true,
});
const file = { name: "Scout", runtime: "scout", model: "scout-1" };

it("makes the agent's attention the file's, removing what only the agent has", () => {
  const agent = mine({
    "interest/sweep": interest("Sweep."),
    "interest/old": interest("Old."),
    "watch/old": timer("old", "Old run."),
  });
  const plan = snapshotUpdate(
    agent,
    scout,
    {
      ...file,
      instructions: "Scout ahead.",
      attention: {
        "interest/sweep": interest("Sweep the floor."),
        "interest/new": interest("New."),
      },
    },
    "Scout ahead.",
  );
  const slugs = (entries: readonly AttentionEntry[] = []) =>
    entries.map(({ slug }) => slug);
  expect(slugs(plan.attention?.added)).toEqual(["interest/new"]);
  expect(slugs(plan.attention?.changed)).toEqual(["interest/sweep"]);
  expect(slugs(plan.attention?.removed)).toEqual(["interest/old", "watch/old"]);
  expect(plan.change).toEqual({
    attention: {
      "interest/old": null,
      "watch/old": null,
      "interest/sweep": interest("Sweep the floor."),
      "interest/new": interest("New."),
    },
    attentionExpected: { ...agent.attention, "interest/new": undefined },
  });
  // What it adds must still be absent when it saves.
  expect(plan.change.attentionExpected).toHaveProperty("interest/new");
  // They save in order, so removals make room under the limit first.
  expect(Object.keys(plan.change.attention ?? {}).slice(0, 2)).toEqual([
    "interest/old",
    "watch/old",
  ]);
});

it("removes all of the agent's attention for a file whose attention is empty", () => {
  const agent = mine({ "interest/sweep": interest("Sweep.") });
  const plan = snapshotUpdate(
    agent,
    scout,
    { ...file, instructions: "Scout ahead.", attention: {} },
    "Scout ahead.",
  );
  expect(plan.change.attention).toEqual({ "interest/sweep": null });
});

it("updates an agent that can't be shared: one whose type has no export, or whose instructions look like they hold a credential", () => {
  const { exportShared: _, ...local } = scout;
  const secret = { instructions: "password: hunter2hunter2" };
  const plan = snapshotUpdate(
    { ...mine({}), config: secret },
    local as RegisteredAgentType,
    { ...file, instructions: "Scout on." },
    "Scout on.",
  );
  expect(plan.change).toEqual({ config: { instructions: "Scout on." } });
  // Without an export there is no model to compare.
  expect(plan.modelDiffers).toBe(false);
});

it("leaves the agent's attention alone for a file without it, and refuses to replace attention that hasn't loaded", () => {
  const agent = mine({ "interest/sweep": interest("Sweep.") });
  const plan = snapshotUpdate(
    agent,
    scout,
    { ...file, instructions: "Scout on." },
    "Scout on.",
  );
  expect(plan.attention).toBeUndefined();
  expect(plan.change).toEqual({ config: { instructions: "Scout on." } });
  expect(() =>
    snapshotUpdate(
      { ...agent, attentionPending: true },
      scout,
      { ...file, instructions: "Scout on.", attention: {} },
      "Scout on.",
    ),
  ).toThrow("Scout's attention hasn't loaded yet");
});

it.each([
  ["type", { type: "event", interest_id: "sweep" }],
  ["Interest", { ...timer("other", "Run."), interest_id: "other" }],
])("refuses to change a watch's %s, naming the watch", (_, value) => {
  const agent = mine({
    "interest/sweep": interest("Sweep."),
    "interest/other": interest("Other."),
    "watch/nightly": timer("sweep", "Run."),
  });
  expect(() =>
    snapshotUpdate(
      agent,
      scout,
      {
        ...file,
        instructions: "Scout ahead.",
        attention: {
          "interest/sweep": interest("Sweep."),
          "interest/other": interest("Other."),
          "watch/nightly": value as AttentionValue,
        },
      },
      "Scout ahead.",
    ),
  ).toThrow("watch nightly");
});

it.each([
  [{ model: "" }, false],
  [{ runtime: "scout", model: "" }, false],
  [{ model: "scout-2" }, true],
  [{ runtime: "other", model: "scout-1" }, true],
])("compares only the harness and model a file names: %j", (named, differs) => {
  const plan = snapshotUpdate(
    mine({}),
    scout,
    { name: "Scout", instructions: "Scout ahead.", ...named },
    "Scout ahead.",
  );
  expect(plan.modelDiffers).toBe(differs);
});
