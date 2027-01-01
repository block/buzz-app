import { renderHook, act } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { Agent, Team } from "../../features/agents/service";
import {
  formatAgentCardModel,
  matchesAgentQuery,
  matchesTeamQuery,
  useAgentDensity,
} from "./agent-density";

const sampleAgent = (overrides: Partial<Agent> = {}): Agent => ({
  key: "a".repeat(64),
  pubkey: "a".repeat(64),
  owner: "f".repeat(64),
  type: "example.harness/local",
  name: "Ada",
  place: "here",
  relay: "https://community.example.org",
  config: {
    instructions: "Focus on concise TypeScript reviews",
    model: "anthropic/claude-opus-4-1",
  },
  skipped: {},
  timers: {},
  attentionEnabled: true,
  attention: {},
  ...overrides,
});

describe("useAgentDensity", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("defaults to cards and persists compact/dense per community scope", () => {
    const scopeA = "https://community-a.example.org:viewer-1";
    const scopeB = "https://community-b.example.org:viewer-1";

    const first = renderHook(() => useAgentDensity(scopeA));
    expect(first.result.current.density).toBe("cards");

    act(() => {
      first.result.current.setDensity("dense");
    });
    expect(first.result.current.density).toBe("dense");

    // Reloading the same scope restores dense; another scope stays cards.
    const reloaded = renderHook(() => useAgentDensity(scopeA));
    expect(reloaded.result.current.density).toBe("dense");

    const other = renderHook(() => useAgentDensity(scopeB));
    expect(other.result.current.density).toBe("cards");

    act(() => {
      reloaded.result.current.setDensity("compact");
    });
    expect(reloaded.result.current.density).toBe("compact");
  });

  it("falls back to cards when saved storage holds an unknown value", () => {
    const scope = "https://community-a.example.org:viewer-1";
    localStorage.setItem(
      `buzz-view.v1:${JSON.stringify([scope, "agents:density"])}`,
      JSON.stringify({ value: "invalid-mode" }),
    );
    const { result } = renderHook(() => useAgentDensity(scope));
    expect(result.current.density).toBe("cards");
  });
});

describe("formatAgentCardModel", () => {
  it("formats gateway and Unity Catalog model IDs identically to native ModelPicker", () => {
    expect(formatAgentCardModel("system.ai.gemini-4-neon")).toBe(
      "Gemini 4 Neon",
    );
    expect(formatAgentCardModel("databricks-claude-opus-4-7")).toBe(
      "Claude Opus 4.7",
    );
    expect(formatAgentCardModel("Anthropic · databricks-gpt-5-5")).toBe(
      "GPT-5.5",
    );
    expect(formatAgentCardModel("fable")).toBe("fable");
    expect(formatAgentCardModel("Builderlab")).toBe("Builderlab");
    expect(formatAgentCardModel("On another device")).toBe("On another device");
    expect(formatAgentCardModel("")).toBe("");
  });
});

describe("matchesAgentQuery", () => {
  it("matches multi-word AND queries across name, @handle, profile about, config, and environment", () => {
    const ada = sampleAgent({
      place: "hosted",
      type: "example.harness/hosted",
    });
    const profile = {
      name: "Ada Lovelace",
      username: "ada_dev",
      about: "Principal reviewer for UI systems",
      nip05: "ada@example.org",
    };
    expect(matchesAgentQuery(ada, "", { profile })).toBe(true);
    expect(matchesAgentQuery(ada, "@ada_dev opus", { profile })).toBe(true);
    expect(matchesAgentQuery(ada, "typescript hosted", { profile })).toBe(true);
    expect(matchesAgentQuery(ada, "principal example.org", { profile })).toBe(
      true,
    );
    expect(matchesAgentQuery(ada, "ada local", { profile })).toBe(false);
  });
});

describe("matchesTeamQuery", () => {
  it("matches team name, instructions, and member names", () => {
    const ada = sampleAgent({ pubkey: "a".repeat(64), name: "Ada" });
    const bo = sampleAgent({ pubkey: "b".repeat(64), name: "Bo" });
    const team: Team = {
      id: "team-1",
      name: "Release Crew",
      instructions: "Coordinate weekly ship trains",
      members: [ada.pubkey, bo.pubkey],
    };
    const byKey = new Map([
      [ada.pubkey, ada],
      [bo.pubkey, bo],
    ]);
    expect(matchesTeamQuery(team, "release bo", byKey)).toBe(true);
    expect(matchesTeamQuery(team, "weekly ada", byKey)).toBe(true);
    expect(matchesTeamQuery(team, "release zoe", byKey)).toBe(false);
  });
});
