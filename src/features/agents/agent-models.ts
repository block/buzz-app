// The models an agent's host last found (NIP-AP `buzz.agent.models`): the
// host writes them, signed with the agent's key, so another device can
// suggest them when it edits the agent's settings. Only a suggestion: it
// never refuses or changes a setting, and never blocks a start.

export const AGENT_MODELS_TYPE = "buzz.agent.models";
export const AGENT_MODELS_TITLE = "Agent models";
/** NIP-AP's limit on a config artifact's encoded content. */
const MAX_CONTENT_BYTES = 131_072;

export type AgentModel = Readonly<{
  id: string;
  label: string;
  provider?: string;
  efforts?: readonly string[];
}>;
export type AgentModels = Readonly<{
  version: 1;
  agentType: string;
  models: readonly AgentModel[];
}>;

const nonblank = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

function model(value: unknown): AgentModel | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { id, label, provider, efforts } = value as Record<string, unknown>;
  if (!nonblank(id) || !nonblank(label)) return;
  if (provider !== undefined && !nonblank(provider)) return;
  if (
    efforts !== undefined &&
    !(
      Array.isArray(efforts) &&
      efforts.every(nonblank) &&
      new Set(efforts).size === efforts.length
    )
  )
    return;
  return {
    id,
    label,
    ...(provider !== undefined && { provider }),
    ...(efforts !== undefined && { efforts: efforts as string[] }),
  };
}

/** The content's models, or undefined when it breaks NIP-AP's rules. Only
 * the known fields are kept. */
export function parseAgentModels(content: string): AgentModels | undefined {
  if (new TextEncoder().encode(content).length > MAX_CONTENT_BYTES) return;
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { version, agentType, models } = value as Record<string, unknown>;
  if (version !== 1 || !nonblank(agentType) || !Array.isArray(models)) return;
  const parsed: AgentModel[] = [];
  const keys = new Set<string>();
  for (const entry of models) {
    const row = model(entry);
    if (!row) return;
    // `provider` (when present) and `id` identify an entry.
    const key = JSON.stringify([row.provider ?? null, row.id]);
    if (keys.has(key)) return;
    keys.add(key);
    parsed.push(row);
  }
  return { version: 1, agentType, models: parsed };
}

/** The models a client may suggest from a current revision: only one the
 * agent signed, for the agent's current type. */
export function agentModelsFrom(
  revision: Readonly<{ pubkey: string; content: string }>,
  agent: string,
  agentType: string,
): AgentModels | undefined {
  if (revision.pubkey !== agent) return;
  const models = parseAgentModels(revision.content);
  return models?.agentType === agentType ? models : undefined;
}

/** The content a host writes for `models`, in a stable form so an unchanged
 * list encodes the same; undefined when it breaks NIP-AP's rules or limit. */
export function agentModelsContent(
  agentType: string,
  models: readonly AgentModel[],
): string | undefined {
  const content = JSON.stringify({
    version: 1,
    agentType,
    models: models.map(({ id, label, provider, efforts }) => ({
      id,
      label,
      ...(provider !== undefined && { provider }),
      ...(efforts !== undefined && { efforts }),
    })),
  });
  return parseAgentModels(content) ? content : undefined;
}
