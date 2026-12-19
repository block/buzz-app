import { npubEncode } from "nostr-tools/nip19";
import { describe, expect, it } from "vitest";
import { resolveIdentityNames } from "./policy";
import { dmDisambiguatingAgents } from "./participant-order";

describe("dmDisambiguatingAgents", () => {
  const resolve = (id: string, fallback: string) => fallback || id;

  it("omits unique and agent-only DMs in collision-only mode and qualifies same-name agents across colliding rooms", () => {
    const alex = "a".repeat(64);
    const carol = "c".repeat(64);
    const dan = "d".repeat(64);
    const scoutOne = "1".repeat(64);
    const scoutTwo = "2".repeat(64);
    const botOld = "3".repeat(64);
    const botLive = "4".repeat(64);

    const profiles = new Map<
      string,
      { isAgent?: true | undefined; name?: string | undefined }
    >([
      [alex, { name: "Alex" }],
      [carol, { name: "Carol" }],
      [dan, { name: "Dan" }],
      [scoutOne, { name: "Scout", isAgent: true }],
      [scoutTwo, { name: "Scout", isAgent: true }],
      [botOld, { name: "OldBot", isAgent: true }],
      [botLive, { name: "LiveBot", isAgent: true }],
    ]);
    const identities = [...profiles].map(([pubkey, p]) => ({
      pubkey,
      name: p.name ?? pubkey,
      ...(p.isAgent ? { isAgent: true } : {}),
    }));
    const policyResolve = (
      id: string,
      fallback: string,
      candidates?: readonly string[],
    ) =>
      resolveIdentityNames(identities, undefined, candidates).get(id)?.name ??
      fallback;
    const archived = new Set([botOld]);

    const map = dmDisambiguatingAgents(
      [
        // Unique mixed DM stays clean in collision-only mode.
        {
          id: "unique-with-agent",
          name: "Dan",
          participants: [dan, botLive],
        },
        // Colliding rooms with Alex: 1:1 plus two distinct Scouts (case-insensitive match).
        { id: "alex-1to1", name: "Alex", participants: [alex] },
        {
          id: "alex-scout-1",
          name: "Alex",
          participants: [alex, scoutOne],
        },
        {
          id: "alex-scout-2",
          name: "alex",
          participants: [alex, scoutTwo],
        },
        // Colliding group pair: Alex, Carol vs Alex, Carol + LiveBot + OldBot.
        {
          id: "group-people",
          name: "Alex, Carol",
          participants: [alex, carol],
        },
        {
          id: "group-agents",
          name: "Alex, Carol",
          participants: [alex, carol, botOld, botLive],
        },
        // Colliding agent-only DMs: agents are already in the label, so no suffix.
        {
          id: "agents-only-a",
          name: "LiveBot, OldBot",
          participants: [botLive, botOld],
        },
        {
          id: "agents-only-b",
          name: "LiveBot, OldBot",
          participants: [botLive, botOld],
        },
      ],
      profiles,
      (id) => archived.has(id),
      policyResolve,
    );

    expect(map.has("unique-with-agent")).toBe(false);
    expect(map.has("alex-1to1")).toBe(false);
    expect(map.has("group-people")).toBe(false);
    expect(map.has("agents-only-a")).toBe(false);
    expect(map.has("agents-only-b")).toBe(false);
    expect(map.get("alex-scout-1")).toEqual([
      {
        id: scoutOne,
        name: `Scout · ${npubEncode(scoutOne).slice(-4)}`,
        archived: false,
      },
    ]);
    expect(map.get("alex-scout-2")).toEqual([
      {
        id: scoutTwo,
        name: `Scout · ${npubEncode(scoutTwo).slice(-4)}`,
        archived: false,
      },
    ]);
    expect(map.get("group-agents")).toEqual([
      { id: botLive, name: "LiveBot", archived: false },
      { id: botOld, name: "OldBot", archived: true },
    ]);
  });

  it("includes unique mixed DMs when onlyCollisions is false while still omitting people-only and agent-only DMs", () => {
    const profiles = new Map<
      string,
      { isAgent?: true | undefined; name?: string | undefined }
    >([
      ["dan", { name: "Dan" }],
      ["alice", { name: "Alice" }],
      ["bot-live", { name: "LiveBot", isAgent: true }],
      ["bot-old", { name: "OldBot", isAgent: true }],
    ]);
    const scopes = new Map<string, readonly string[] | undefined>();
    const archived = new Set(["bot-old"]);

    const map = dmDisambiguatingAgents(
      [
        { id: "unique-mixed", name: "Dan", participants: ["dan", "bot-live"] },
        { id: "people-only", name: "Alice", participants: ["alice"] },
        {
          id: "agent-only",
          name: "LiveBot",
          participants: ["bot-live"],
        },
        {
          id: "colliding-a",
          name: "Alice",
          participants: ["alice", "bot-live"],
        },
        {
          id: "colliding-b",
          name: "Alice",
          participants: ["alice", "bot-old"],
        },
      ],
      profiles,
      (id) => archived.has(id),
      (id, fallback, candidates) => {
        scopes.set(`${id}:${candidates?.length ?? 0}`, candidates);
        return resolve(id, fallback);
      },
      { onlyCollisions: false },
    );

    expect(map.get("unique-mixed")).toEqual([
      { id: "bot-live", name: "LiveBot", archived: false },
    ]);
    expect(map.has("people-only")).toBe(false);
    expect(map.has("agent-only")).toBe(false);
    expect(map.get("colliding-a")).toEqual([
      { id: "bot-live", name: "LiveBot", archived: false },
    ]);
    expect(map.get("colliding-b")).toEqual([
      { id: "bot-old", name: "OldBot", archived: true },
    ]);
    // Unique mixed DM keeps its own participants scope; colliding rooms share the union.
    expect(scopes.get("bot-live:2")).toEqual(["dan", "bot-live"]);
    expect(scopes.get("bot-live:3")).toEqual(["alice", "bot-live", "bot-old"]);
    expect(scopes.get("bot-old:3")).toEqual(["alice", "bot-live", "bot-old"]);
  });
});
