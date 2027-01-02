import { describe, expect, it } from "vitest";
import {
  agentModelsContent,
  agentModelsFrom,
  parseAgentModels,
} from "./agent-models";

const agent = "a".repeat(64);
const content = (models: unknown, extra: object = {}) =>
  JSON.stringify({ version: 1, agentType: "goose", models, ...extra });

describe("parseAgentModels", () => {
  it("keeps the known fields of valid rows", () => {
    expect(
      parseAgentModels(
        content(
          [
            { id: "m", label: "M", provider: "p", efforts: ["low", "high"] },
            { id: "m", label: "M elsewhere", provider: "q", extra: 1 },
            { id: "n", label: "N" },
          ],
          { note: "kept out" },
        ),
      ),
    ).toEqual({
      version: 1,
      agentType: "goose",
      models: [
        { id: "m", label: "M", provider: "p", efforts: ["low", "high"] },
        { id: "m", label: "M elsewhere", provider: "q" },
        { id: "n", label: "N" },
      ],
    });
  });

  it.each([
    ["not JSON", "{"],
    ["another version", content([], { version: 2 })],
    ["a blank agent type", content([], { agentType: " " })],
    ["models that aren't a list", content({})],
    ["a blank id", content([{ id: "", label: "M" }])],
    ["a missing label", content([{ id: "m" }])],
    ["a blank provider", content([{ id: "m", label: "M", provider: "" }])],
    [
      "efforts that aren't a list",
      content([{ id: "m", label: "M", efforts: "low" }]),
    ],
    [
      "a blank effort",
      content([{ id: "m", label: "M", efforts: ["low", ""] }]),
    ],
    [
      "a repeated effort",
      content([{ id: "m", label: "M", efforts: ["low", "low"] }]),
    ],
    [
      "a repeated provider and id",
      content([
        { id: "m", label: "M", provider: "p" },
        { id: "m", label: "Again", provider: "p" },
      ]),
    ],
    [
      "a repeated id with no provider",
      content([
        { id: "m", label: "M" },
        { id: "m", label: "Again" },
      ]),
    ],
    [
      "content over the size limit",
      content([{ id: "m", label: "x".repeat(131_072) }]),
    ],
  ])("rejects %s", (_, text) => {
    expect(parseAgentModels(text)).toBeUndefined();
  });
});

describe("agentModelsFrom", () => {
  const revision = {
    pubkey: agent,
    content: content([{ id: "m", label: "M" }]),
  };

  it("takes a revision the agent signed for its current type", () => {
    expect(agentModelsFrom(revision, agent, "goose")?.models).toEqual([
      { id: "m", label: "M" },
    ]);
  });

  it("ignores another signer or another agent type", () => {
    expect(agentModelsFrom(revision, "b".repeat(64), "goose")).toBeUndefined();
    expect(agentModelsFrom(revision, agent, "codex")).toBeUndefined();
  });
});

describe("agentModelsContent", () => {
  it("encodes the same list the same way, whatever its rows' key order", () => {
    expect(
      agentModelsContent("goose", [
        { label: "M", efforts: ["low"], id: "m", provider: "p" },
      ]),
    ).toBe(
      agentModelsContent("goose", [
        { provider: "p", id: "m", label: "M", efforts: ["low"] },
      ]),
    );
  });

  it("refuses a list the spec doesn't allow", () => {
    expect(
      agentModelsContent("goose", [
        { id: "m", label: "M" },
        { id: "m", label: "M" },
      ]),
    ).toBeUndefined();
  });
});
