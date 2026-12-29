// Updating an agent you have from a snapshot file, keeping its key, chats and
// channels: the file's name, instructions and any picture replace the agent's, and
// the file's attention, when it has the field, becomes the agent's attention.
// The rest of its config, its harness and its model stay as they are.
import type { AttentionValue } from "./attention";
import type { SnapshotDefinition } from "./agent-share";
import type { Agent, AgentChange, RegisteredAgentType } from "./service";

/** What updating `agent` from a snapshot changes. */
export type SnapshotUpdate = Readonly<{
  change: AgentChange;
  /** "name", "picture" and "instructions", for those that differ. */
  fields: readonly string[];
  /** Attention slugs by what the update does to them; absent when the file
   * has no attention, which leaves the agent's as it is. */
  attention?: Readonly<{
    added: readonly string[];
    changed: readonly string[];
    removed: readonly string[];
  }>;
  /** The file names another runtime or model than the agent uses, as far as
   * the agent's type can tell. */
  modelDiffers: boolean;
}>;

/** The change that makes `agent` match `shared`, with `instructions` as the
 * owner left them in the dialog. Throws when it can't be applied as shown. */
export function snapshotUpdate(
  agent: Agent,
  type: RegisteredAgentType,
  shared: SnapshotDefinition,
  instructions: string,
): SnapshotUpdate {
  const { adopt } = type;
  if (!adopt)
    throw new Error(`${type.title} agents have no instructions to set`);
  requireLoaded(agent, shared);
  const own = {
    name: agent.name,
    picture: agent.picture,
    instructions: type.carry?.(agent.config).instructions ?? "",
  };
  const runs = type.exportShared?.(agent.config);
  const fields = changedFields(own, { ...shared, instructions });
  const attention = shared.attention && attentionChanges(agent, shared);
  const change: AgentChange = {
    ...(fields.includes("name") && { name: shared.name }),
    ...(fields.includes("picture") && { picture: shared.picture }),
    ...(fields.includes("instructions") && {
      config: adopt({ instructions }, agent.config),
      ...(agent.configBase && { base: agent.configBase }),
    }),
    ...(attention && {
      attention: attention.values,
      // One made since under a slug this adds is not overwritten unseen.
      attentionExpected: {
        ...agent.attention,
        ...Object.fromEntries(
          attention.summary.added.map((slug) => [slug, undefined]),
        ),
      },
    }),
  };
  return {
    change,
    fields,
    ...(attention && { attention: attention.summary }),
    modelDiffers: !!runs && route(runs) !== route(shared),
  };
}

/** Throws unless what the update replaces has loaded, so it starts from the
 * agent's current settings and attention. */
function requireLoaded(agent: Agent, shared: SnapshotDefinition) {
  // Its synced settings and instructions are left out of `config` then.
  if (agent.configProblem) throw new Error(agent.configProblem);
  if (shared.attention && (agent.attentionProblem ?? agent.attentionPending))
    throw new Error(
      `${agent.name}'s attention hasn't loaded yet, so it can't be replaced. Try again in a moment.`,
    );
}

type Shown = Readonly<{
  name: string;
  picture?: string | undefined;
  instructions: string;
}>;

/** The profile and instruction fields `wanted` would change. */
function changedFields(own: Shown, wanted: Shown) {
  return [
    own.name !== wanted.name && "name",
    // A file without a picture, as one written from Git, keeps the agent's.
    !!wanted.picture && own.picture !== wanted.picture && "picture",
    own.instructions !== wanted.instructions && "instructions",
  ].filter((field): field is string => !!field);
}

/** The runtime, model and provider, to compare. */
const route = ({
  runtime,
  model,
  provider = "",
}: Pick<SnapshotDefinition, "runtime" | "model" | "provider">) =>
  JSON.stringify([runtime, model.trim(), provider.trim()]);

/** The writes that make the agent's attention the file's: objects only the
 * agent has are removed, and the file's are written unless the agent already
 * has them, so an unchanged timer keeps its schedule. Removals come first:
 * they save in order, and each addition must fit the limit. */
function attentionChanges(agent: Agent, shared: SnapshotDefinition) {
  const wanted = shared.attention ?? {};
  const removed = Object.keys(agent.attention).filter(
    (slug) => !Object.hasOwn(wanted, slug),
  );
  const values: Record<string, AttentionValue | null> = Object.fromEntries(
    removed.map((slug) => [slug, null]),
  );
  const added: string[] = [];
  const changed: string[] = [];
  for (const [slug, value] of Object.entries(wanted)) {
    const current = Object.hasOwn(agent.attention, slug)
      ? agent.attention[slug]
      : undefined;
    if (current && samePortable(current.value, value)) continue;
    values[slug] = value;
    (current ? changed : added).push(slug);
  }
  return { values, summary: { added, changed, removed } };
}

/** Whether two values are the same apart from when the watch was armed. */
function samePortable(a: AttentionValue, b: AttentionValue) {
  return canonical(portable(a)) === canonical(portable(b));
}

function portable(value: AttentionValue) {
  const {
    armed_at: _,
    since: __,
    ...rest
  } = value as AttentionValue & { armed_at?: number; since?: number };
  return rest;
}

/** JSON with object keys sorted, so key order doesn't count as a change. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value);
}
