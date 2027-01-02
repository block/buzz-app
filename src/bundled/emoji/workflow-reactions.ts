import { parseDocument } from "yaml";
import { isUnicodeEmojiOnly } from "../../features/messages/emoji-size";
import { isReactionShortcode } from "../../features/relay/emoji";
import { record, workflowYaml } from "../../features/workflows/protocol";
import type { WorkflowDefinition } from "../../features/workflows/types";
import { parseConditionExpressions } from "../workflows/workflowConditionExpression";

export type WorkflowReaction = Readonly<{
  emoji: string;
  labels: readonly string[];
}>;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function reaction(value: unknown): string | undefined {
  if (typeof value !== "string" || value !== value.trim()) return;
  return isReactionShortcode(value) ||
    (isUnicodeEmojiOnly(value) && [...graphemes.segment(value)].length === 1)
    ? value
    : undefined;
}
function conditionEmoji(
  value: unknown,
): { emoji?: string; excluded?: string } | undefined {
  if (value === undefined || value === "true") return {};
  if (typeof value !== "string" || !value.trim()) return;
  const parsed = parseConditionExpressions(value, "reaction_added");
  if (!parsed) return;
  const condition = parsed.find(({ field }) => field === "trigger_emoji");
  if (!condition) return {};
  const emoji = reaction(condition.value);
  if (!emoji) return;
  return condition.operator === "equals" ? { emoji } : { excluded: emoji };
}

/** Configuration discovery only. Never evaluate expressions or predict a run.
 * Unknown predicates are omitted rather than guessed. Preserve literal emoji,
 * including skin tones, and group all known actions behind one reaction. */
export function workflowReactions(
  definitions: readonly WorkflowDefinition[],
  channelId: string,
) {
  const grouped = new Map<string, Set<string>>();
  let incomplete = false;
  const add = (emoji: string, label: string) => {
    const labels = grouped.get(emoji) ?? new Set<string>();
    labels.add(label);
    grouped.set(emoji, labels);
  };
  for (const definition of definitions) {
    if (definition.channelId !== channelId) continue;
    try {
      const summary = workflowYaml(definition.yaml);
      if (!summary.enabled) continue;
      // workflowYaml has already bounded bytes, aliases and structural shape.
      const config: unknown = parseDocument(definition.yaml).toJS({
        maxAliasCount: 50,
      });
      if (
        !record(config) ||
        !record(config.trigger) ||
        !Array.isArray(config.steps)
      )
        continue;
      const trigger = config.trigger;
      if (trigger.on !== "reaction_added" || trigger.filter === "false")
        continue;
      const declared = reaction(trigger.emoji);
      const filtered = conditionEmoji(trigger.filter);
      if (!filtered || (trigger.emoji !== undefined && !declared)) {
        incomplete = true;
        continue;
      }
      if (declared && filtered.emoji && declared !== filtered.emoji) continue;
      const fixed = declared ?? filtered.emoji;
      if (fixed && fixed === filtered.excluded) continue;
      let found = false;
      let unlistedStep = false;
      for (const step of config.steps) {
        if (!record(step) || step.if === "false") continue;
        const branch = conditionEmoji(step.if);
        if (!branch) {
          incomplete = true;
          unlistedStep = true;
          continue;
        }
        if (fixed && branch.emoji && fixed !== branch.emoji) continue;
        const emoji = fixed ?? branch.emoji;
        // Broad reaction/author/message conditions have no finite emoji list.
        if (!emoji) continue;
        if (emoji === filtered.excluded || emoji === branch.excluded) continue;
        const name =
          typeof step.name === "string" && step.name.trim()
            ? step.name.trim()
            : String(step.id).replaceAll("_", " ");
        add(emoji, branch.emoji ? `${summary.name} — ${name}` : summary.name);
        found = true;
      }
      if (fixed && !found && unlistedStep) {
        // Preserve a declared trigger with unsupported step predicates, but not
        // a known conflicting emoji branch. The partial notice still applies.
        add(fixed, summary.name);
      }
    } catch {
      // A malformed or newer definition must not take away the ordinary picker.
      incomplete = true;
    }
  }
  return {
    items: [...grouped].map(([emoji, labels]) => ({
      emoji,
      labels: [...labels],
    })),
    incomplete,
  };
}
