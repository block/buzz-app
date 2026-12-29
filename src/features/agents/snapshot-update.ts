// Updating an agent you have from a snapshot file, keeping its key, chats and
// channels: the file's name, instructions and any picture replace the agent's, and
// the file's attention, when it has the field, becomes the agent's attention.
// The rest of its config, its harness and its model stay as they are.
import type { AttentionValue } from "./attention";
import type { SnapshotDefinition } from "./agent-share";
import type { ImportedAttention } from "./snapshot-attention";
import type { Agent, AgentChange, RegisteredAgentType } from "./service";

/** An attention object by slug: the file's, or for a removed one the agent's. */
export type AttentionEntry = Readonly<{ slug: string; value: AttentionValue }>;

/** What updating `agent` from a snapshot changes. */
export type SnapshotUpdate = Readonly<{
  change: AgentChange;
  /** "name", "picture" and "instructions", for those that differ. */
  fields: readonly string[];
  /** Attention objects by what the update does to them; absent when the file
   * has no attention, which leaves the agent's as it is. */
  attention?: Readonly<{
    added: readonly AttentionEntry[];
    changed: readonly AttentionEntry[];
    removed: readonly AttentionEntry[];
  }>;
  /** The file names another runtime, provider or model than the agent uses, as
   * far as the agent's type can tell. */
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
  const loading = loadProblem(agent, shared);
  if (loading) throw new Error(loading);
  const fields = changedFields(shownOf(agent, type), {
    ...shared,
    instructions,
  });
  const attention =
    shared.attention && attentionChanges(agent, shared.attention);
  const change: AgentChange = {
    ...(fields.includes("name") && { name: shared.name }),
    ...(fields.includes("picture") && { picture: shared.picture }),
    ...(fields.includes("instructions") && {
      config: adopt({ instructions }, agent.config),
      ...(agent.configBase && { base: agent.configBase }),
    }),
    ...attention?.change,
  };
  return {
    change,
    fields,
    ...(attention && { attention: attention.summary }),
    modelDiffers: namesOther(shared, type.exportShared?.(agent.config)),
  };
}

/** Why what the update replaces hasn't loaded, so an update can't start from
 * the agent's current settings and attention yet. */
export function loadProblem(agent: Agent, shared: SnapshotDefinition) {
  // Its synced settings and instructions are left out of `config` then.
  if (agent.configProblem) return agent.configProblem;
  if (shared.attention && (agent.attentionProblem ?? agent.attentionPending))
    return `${agent.name}'s attention hasn't loaded yet, so it can't be replaced. Try again in a moment.`;
  return undefined;
}

/** Whether anything an update from `shared` starts from differs between two
 * reads of an agent. */
export function changedSince(
  before: Agent,
  now: Agent,
  shared: SnapshotDefinition,
) {
  const read = ({ name, picture, config, attention }: Agent) =>
    canonical([name, picture, config, shared.attention && attention]);
  return read(before) !== read(now);
}

type Shown = Readonly<{
  name: string;
  picture?: string | undefined;
  instructions: string;
}>;

const shownOf = (
  { name, picture, config }: Agent,
  type: RegisteredAgentType,
): Shown => ({
  name,
  picture,
  instructions: type.carry?.(config).instructions ?? "",
});

/** The profile and instruction fields `wanted` would change. */
function changedFields(own: Shown, wanted: Shown) {
  return [
    own.name !== wanted.name && "name",
    // A file without a picture, as one written from Git, keeps the agent's.
    !!wanted.picture && own.picture !== wanted.picture && "picture",
    own.instructions !== wanted.instructions && "instructions",
  ].filter((field): field is string => !!field);
}

type Route = Pick<SnapshotDefinition, "runtime" | "model" | "provider">;

/** Whether `file` names a runtime, provider or model other than what `runs`;
 * one it leaves out is not a difference, and nor is any when `runs` is unknown. */
const namesOther = (file: Route, runs: Route | undefined) =>
  !!runs &&
  (["runtime", "provider", "model"] as const).some((key) => {
    const named = file[key]?.trim();
    return !!named && named !== runs[key]?.trim();
  });

/** The writes that make the agent's attention `wanted`: objects only the agent
 * has are removed, and the file's are written unless the agent already has
 * them, so an unchanged timer keeps its schedule. */
function attentionChanges(agent: Agent, wanted: ImportedAttention) {
  const file = Object.entries(wanted).map(([slug, value]) => ({ slug, value }));
  const removed = Object.values(agent.attention).filter(
    ({ slug }) => !wanted[slug],
  );
  const added = file.filter(({ slug }) => !agent.attention[slug]);
  const changed = file.filter(({ slug, value }) => {
    const current = agent.attention[slug]?.value;
    return current && !samePortable(current, value);
  });
  for (const entry of changed) requireSameWatch(agent, entry);
  return {
    summary: { added, changed, removed },
    change: {
      // Removals come first: they save in order, and each addition must fit
      // the limit.
      attention: Object.fromEntries([
        ...removed.map(({ slug }) => [slug, null] as const),
        ...[...added, ...changed].map(
          ({ slug, value }) => [slug, value] as const,
        ),
      ]),
      // One made since under a slug this adds is not overwritten unseen.
      attentionExpected: {
        ...agent.attention,
        ...Object.fromEntries(added.map(({ slug }) => [slug, undefined])),
      },
    },
  };
}

/** What stays the same for as long as a watch keeps its ID. */
const binding = (value: AttentionValue) =>
  value.type === "interest" ? "" : `${value.type} ${value.interest_id}`;

/** Throws when `entry` would make a watch of the agent's another one under the
 * same ID, as an agent's own checked write does. */
function requireSameWatch(agent: Agent, { slug, value }: AttentionEntry) {
  const prior = agent.attention[slug];
  if (prior && binding(prior.value) !== binding(value))
    throw new Error(
      `The file changes the type or Interest of watch ${slug.slice("watch/".length)}, which an update can't do. Give it a new ID in the file.`,
    );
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
