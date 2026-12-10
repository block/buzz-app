import { describe, expect, it } from "vitest";
import { dmDisambiguatingAgents } from "./participant-order";

describe("dmDisambiguatingAgents", () => {
  const resolve = (id: string, fallback: string) => fallback || id;

  it("omits unique and agent-only DMs and disambiguates colliding DMs by their unnamed agents", () => {
    const profiles = new Map<
      string,
      { isAgent?: true | undefined; name?: string | undefined }
    >([
      ["alice", { name: "Alice" }],
      ["carol", { name: "Carol" }],
      ["dan", { name: "Dan" }],
      ["bot-old", { name: "OldBot", isAgent: true }],
      ["bot-live", { name: "LiveBot", isAgent: true }],
    ]);
    const archived = new Set(["bot-old"]);

    const map = dmDisambiguatingAgents(
      [
        // Unique DM with an agent: stays clean.
        {
          id: "unique-with-agent",
          name: "Dan",
          participants: ["dan", "bot-live"],
        },
        // Colliding pair: 1:1 Alice vs Alice + archived OldBot.
        { id: "alice-1to1", name: "Alice", participants: ["alice"] },
        {
          id: "alice-old-bot",
          name: "Alice",
          participants: ["alice", "bot-old"],
        },
        // Colliding group pair: Alice, Carol vs Alice, Carol + LiveBot + OldBot.
        {
          id: "group-people",
          name: "Alice, Carol",
          participants: ["alice", "carol"],
        },
        {
          id: "group-agents",
          name: "Alice, Carol",
          participants: ["alice", "carol", "bot-old", "bot-live"],
        },
        // Colliding agent-only DMs: agents are already in the label, so no suffix.
        {
          id: "agents-only-a",
          name: "LiveBot, OldBot",
          participants: ["bot-live", "bot-old"],
        },
        {
          id: "agents-only-b",
          name: "LiveBot, OldBot",
          participants: ["bot-live", "bot-old"],
        },
      ],
      profiles,
      (id) => archived.has(id),
      resolve,
    );

    expect(map.has("unique-with-agent")).toBe(false);
    expect(map.has("alice-1to1")).toBe(false);
    expect(map.has("group-people")).toBe(false);
    expect(map.has("agents-only-a")).toBe(false);
    expect(map.has("agents-only-b")).toBe(false);
    expect(map.get("alice-old-bot")).toEqual([
      { id: "bot-old", name: "OldBot", archived: true },
    ]);
    expect(map.get("group-agents")).toEqual([
      { id: "bot-live", name: "LiveBot", archived: false },
      { id: "bot-old", name: "OldBot", archived: true },
    ]);
  });
});
