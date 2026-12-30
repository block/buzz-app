// The models this host can run for each agent type, looked up once per start
// and encoded as `buzz.agent.models` content for the owner's app.
import {
  AGENT_MODELS_TITLE,
  AGENT_MODELS_TYPE,
  agentModelsContent,
  parseAgentModels,
} from "../features/agents/agent-models";
import {
  artifactD,
  artifactOp,
  artifactTemplate,
  deliver,
  readHead,
} from "../features/agents/agent-config-artifacts";
import { win32 } from "node:path";
import { carried, edited, headFields } from "../features/agents/config-writes";
import type { RelaySession } from "../features/relay/session";
import type { AgentType } from "../features/agents/types";

type Listed = Pick<AgentType, "hostModels"> & { key: string };

/** Returns each type's content, looked up on first use. Undefined when the
 * type lists none, the lookup fails, or the list is too large to publish. */
export function hostModels(types: () => readonly Listed[]) {
  const found = new Map<string, Promise<string | undefined>>();
  return (key: string) => {
    let content = found.get(key);
    if (!content) {
      content = list(
        types().find((type) => type.key === key),
        key,
      );
      found.set(key, content);
    }
    return content;
  };
}

async function list(type: Listed | undefined, key: string) {
  if (!type?.hostModels) return undefined;
  try {
    // Routes are this host's own, and a path (llama.cpp's model file) is
    // machine-local: neither is a model the owner can pick elsewhere.
    const models = (await type.hostModels()).filter(
      (model) => !model.id.startsWith("route:") && !win32.isAbsolute(model.id),
    );
    // A lookup that quietly found nothing never replaces an earlier list.
    if (!models.length) {
      console.warn(`No ${key} models were listed`);
      return undefined;
    }
    const content = agentModelsContent(key, models);
    if (content === undefined)
      console.warn(`The ${key} model list is too large or invalid to publish`);
    return content;
  } catch (error) {
    console.warn(`Could not list the ${key} models`, error);
    return undefined;
  }
}

/** Writes the host's model list to `channel` when it changed and the owner
 * has not deleted it. Never awaited by a start; a failure is only logged. */
export async function publishModels(
  read: NonNullable<RelaySession["snapshotRead"]>,
  writer: RelaySession["configArtifactWriter"],
  channel: string,
  models: (() => Promise<string | undefined>) | undefined,
  signal: AbortSignal,
) {
  const content = await models?.();
  if (content === undefined || signal.aborted) return;
  if (!writer)
    return console.warn(
      "The relay takes no artifacts: the models were not written",
    );
  const d = await artifactD(AGENT_MODELS_TYPE, channel);
  const head = await readHead(read, channel, d, signal);
  if (head && artifactOp(head) === "delete") return;
  // Fields and tags a newer host wrote are kept, never dropped.
  const merged = edited(
    head,
    keepRowFields(headFields(head), JSON.parse(content)),
  );
  if (head?.content === merged) return;
  if (!parseAgentModels(merged))
    return console.warn(
      "The merged model list is too large or invalid to publish",
    );
  const event = await writer.sign(
    artifactTemplate({
      channel,
      type: AGENT_MODELS_TYPE,
      d,
      op: head ? "update" : "create",
      title: AGENT_MODELS_TITLE,
      content: merged,
      extra: carried(head),
      ...(head ? { prev: head.id } : {}),
    }),
    signal,
  );
  const delivery = await deliver(writer, event, signal);
  if (delivery.status !== "accepted")
    console.warn(
      `The agent's models were ${delivery.status}: ${delivery.message}`,
    );
}

const KNOWN_ROW = new Set(["id", "label", "provider", "efforts"]);
type Row = Readonly<Record<string, unknown>>;
const rowKey = (row: Row) => JSON.stringify([row.provider ?? null, row.id]);

/** Each listed model with the fields a newer host added to the same
 * `(provider, id)` row: known fields from the lookup first, so an unchanged
 * list encodes the same. Another agent type's rows keep nothing. */
function keepRowFields(
  old: Readonly<Record<string, unknown>>,
  next: { agentType: string; models: readonly Row[] },
) {
  if (old.agentType !== next.agentType || !Array.isArray(old.models))
    return next;
  const prior = new Map(
    (old.models as unknown[])
      .filter((row): row is Row => !!row && typeof row === "object")
      .map((row) => [rowKey(row), row]),
  );
  return {
    ...next,
    models: next.models.map((row) => ({
      ...row,
      ...Object.fromEntries(
        Object.entries(prior.get(rowKey(row)) ?? {}).filter(
          ([name]) => !KNOWN_ROW.has(name),
        ),
      ),
    })),
  };
}
