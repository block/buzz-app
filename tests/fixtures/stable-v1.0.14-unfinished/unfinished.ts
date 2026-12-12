import type { AgentStore } from "../../../src/features/agents/store";

const PUBKEY = /^[0-9a-f]{64}$/;

/** A hosted agent its provider made whose setup has not finished. Kept so
 * Finish setup continues it instead of the provider making another. */
export type Unfinished = Readonly<{
  pubkey: string;
  /** The agent type's key, `pluginId/typeId`. */
  type: string;
  name: string;
  /** Its `wss://` community. */
  relay: string;
  owner: string;
  /** The HTTPS image URL it was made with, listed once it is set up. */
  picture?: string;
  /** Provider-owned creation settings, retained only until setup succeeds. */
  config?: unknown;
}>;
export const UNFINISHED_KEY = "buzz.agents.unfinished.v1";

/** Reads every unfinished setup, skipping any that is not one. */
export function readUnfinished(storage: AgentStore): readonly Unfinished[] {
  let stored: unknown;
  try {
    stored = JSON.parse(storage.get(UNFINISHED_KEY) ?? "null");
  } catch {
    return [];
  }
  const agents =
    (stored as { version?: unknown } | null)?.version === 1
      ? (stored as { agents: unknown }).agents
      : undefined;
  if (!Array.isArray(agents)) return [];
  return agents.flatMap((agent: Partial<Unfinished> | null) =>
    PUBKEY.test(agent?.pubkey ?? "") &&
    PUBKEY.test(agent?.owner ?? "") &&
    typeof agent?.type === "string" &&
    typeof agent.name === "string" &&
    typeof agent.relay === "string"
      ? [
          {
            pubkey: agent.pubkey as string,
            type: agent.type,
            name: agent.name,
            relay: agent.relay,
            owner: agent.owner as string,
            ...(typeof agent.picture === "string"
              ? { picture: agent.picture }
              : {}),
            ...(agent.config !== undefined ? { config: agent.config } : {}),
          },
        ]
      : [],
  );
}

export function writeUnfinished(
  storage: AgentStore,
  agents: readonly Unfinished[],
) {
  return storage.set(UNFINISHED_KEY, JSON.stringify({ version: 1, agents }));
}
