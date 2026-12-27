import { expect, it } from "vitest";
import { reasoningPublicText } from "./codex-reasoning-text";

it("mirrors transcript reasoning text", () => {
  expect(
    reasoningPublicText({
      type: "reasoning",
      summary: ["Looking at tests"],
      content: ["Raw"],
    }),
  ).toBe("Looking at tests\n\nRaw");
});
