import { expect, test } from "vitest";
import { explainTurn, shownModels } from "./setup";

const SETTINGS = "buzz://settings?section=agents&provider=buzz.pi%2Fpi";

const model = (id: string, label: string) => ({ id, label, thinking: [] });

test("sorts provider models naturally by label without mutating input", () => {
  const input = [
    model("gpt-10", "GPT-10"),
    model("claude-opus-4-5", "Claude Opus 4.5"),
    model("gpt-2", "GPT-2"),
    model("claude-fable-5-2", "Claude Fable 5.2"),
  ];
  expect(shownModels(input).map(({ label }) => label)).toEqual([
    "Claude Fable 5.2",
    "Claude Opus 4.5",
    "GPT-2",
    "GPT-10",
  ]);
  expect(input.map(({ id }) => id)).toEqual([
    "gpt-10",
    "claude-opus-4-5",
    "gpt-2",
    "claude-fable-5-2",
  ]);
});

test("explains a provider Pi has no key for, quoting Pi", () => {
  expect(explainTurn("Provider is not configured: openai", SETTINGS)).toBe(
    `Pi isn't connected to openai. Head to [Settings](${SETTINGS}) to add a key or sign in.\n\nPi said:\n> Provider is not configured: openai`,
  );
});

test("leaves any other failure as it is", () => {
  expect(explainTurn("401 invalid x-api-key", SETTINGS)).toBe(
    "401 invalid x-api-key",
  );
});
