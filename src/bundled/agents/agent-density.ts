import { useCallback, useSyncExternalStore } from "react";
import { formatModelDisplayName } from "../../features/agents/formatModelDisplayName";
import type {
  Agent,
  RegisteredAgentType,
  Team,
} from "../../features/agents/service";
import type { Profile } from "../../features/relay/contracts";
import {
  readView,
  subscribeView,
  viewRevision,
  writeView,
} from "../../shared/view-state";

export type AgentGridDensity = "cards" | "compact" | "dense";

const KEY = "agents:density";

const LEGACY_MAP: Record<string, AgentGridDensity> = {
  "1x": "cards",
  "2x": "compact",
  "3x": "dense",
  "4": "cards",
  "6": "compact",
  "8": "dense",
};

export function isAgentGridDensity(value: unknown): value is AgentGridDensity {
  return value === "cards" || value === "compact" || value === "dense";
}

export function normalizeAgentGridDensity(value: unknown): AgentGridDensity {
  if (isAgentGridDensity(value)) return value;
  if (typeof value === "string" && value in LEGACY_MAP) {
    return LEGACY_MAP[value] ?? "cards";
  }
  return "cards";
}

/** Display density for the Your agents grid, persisted per account/community scope. */
export function useAgentDensity(scope: string | undefined) {
  useSyncExternalStore(
    useCallback(
      (notify) => (scope ? subscribeView(scope, notify, KEY) : () => {}),
      [scope],
    ),
    () => (scope ? viewRevision(scope, KEY) : null),
  );
  const raw = scope ? readView<unknown>(scope, KEY, "cards") : "cards";
  const density: AgentGridDensity = normalizeAgentGridDensity(raw);
  const setDensity = useCallback(
    (next: AgentGridDensity) => {
      if (!scope) return false;
      return writeView(scope, KEY, next);
    },
    [scope],
  );
  return { density, setDensity };
}

const MODEL_DISPLAY_PREFIXES = ["databricks-", "goose-"] as const;

/** Formats an agent's model/summary string using Buzz's native model display formatter. */
export function formatAgentCardModel(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.includes(" · ")) {
    const parts = trimmed
      .split(" · ")
      .map((part) => part.trim())
      .filter(Boolean);
    const modelPart = parts[parts.length - 1] ?? trimmed;
    return formatModelDisplayName(modelPart, MODEL_DISPLAY_PREFIXES);
  }
  return formatModelDisplayName(trimmed, MODEL_DISPLAY_PREFIXES);
}

function environmentLabel(agent: Agent): string {
  if (agent.place === "hosted") return "Hosted";
  if (agent.place === "elsewhere") return "Other device";
  return "Local";
}

const CONFIG_SEARCH_KEYS = [
  "instructions",
  "systemPrompt",
  "system_prompt",
  "prompt",
  "description",
  "persona",
  "role",
  "about",
  "model",
  "provider",
] as const;

function parseTerms(query: string): string[] {
  const trimmed = query.trim().toLowerCase();
  return trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
}

function matchesAllTerms(haystack: string, terms: readonly string[]): boolean {
  return terms.every((term) => {
    if (haystack.includes(term)) return true;
    if (term.startsWith("@") && term.length > 1) {
      return haystack.includes(term.slice(1));
    }
    return false;
  });
}

/** Multi-word AND live matcher across agent name, Kind 0 profile, config, harness, env, and pubkey. */
export function matchesAgentQuery(
  agent: Agent,
  query: string,
  context: {
    type?: RegisteredAgentType | undefined;
    summary?: string | undefined;
    profile?:
      | Pick<Profile, "name" | "username" | "about" | "nip05">
      | undefined;
  } = {},
): boolean {
  const terms = parseTerms(query);
  if (terms.length === 0) return true;
  const parts: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed) parts.push(trimmed);
    }
  };
  push(agent.name);
  push(agent.pubkey);
  push(agent.type);
  push(environmentLabel(agent));
  push(context.summary);
  if (context.type) push(context.type.title);
  if (context.profile) {
    push(context.profile.name);
    push(context.profile.username);
    if (context.profile.username) push(`@${context.profile.username}`);
    push(context.profile.about);
    push(context.profile.nip05);
  }
  if (agent.config && typeof agent.config === "object") {
    const record = agent.config as Record<string, unknown>;
    for (const key of CONFIG_SEARCH_KEYS) {
      push(record[key]);
    }
  }
  return matchesAllTerms(parts.join(" ").toLowerCase(), terms);
}

/** Multi-word AND live matcher across team name, instructions, and member names. */
export function matchesTeamQuery(
  team: Team,
  query: string,
  agentsByPubkey: ReadonlyMap<string, Agent>,
): boolean {
  const terms = parseTerms(query);
  if (terms.length === 0) return true;
  const parts: string[] = [team.name];
  if (team.instructions) parts.push(team.instructions);
  for (const pubkey of team.members) {
    const member = agentsByPubkey.get(pubkey);
    if (member?.name) parts.push(member.name);
  }
  return matchesAllTerms(parts.join(" ").toLowerCase(), terms);
}
