// Auto-fix: the owner asks an agent in a Solo chat to keep its pull request
// green and handle its feedback. It saves, as the owner, the Interest and the
// pull request watch the agent would make itself with interest_set and
// github_watch_pr, so both ways share one watch per pull request and agent.
import {
  interestPaused,
  interestSlug,
  sourceCompleted,
  watchSlug,
  type AttentionObject,
  type AttentionValue,
  type Interest,
  type SourceWatch,
} from "../../features/agents/attention";
import type { Agent, AgentChange } from "../../features/agents/service";
import { subscription } from "./watcher";

/** The Interest auto-fix makes for the watch `watchId`. */
export const autoFixInterestId = (watchId: string) =>
  `autofix-${watchId.replace(/^github-/, "")}`;

export function autoFixInterest(url: string, label: string): Interest {
  return {
    type: "interest",
    title: `Auto-fix ${label}`,
    summary: "Fix failing checks and handle review feedback until it merges.",
    instructions: [
      `Keep ${url} green and handle its feedback until it merges. The owner turned this on from the pull request's Auto-fix switch.`,
      "",
      "- CI failed: read the failed jobs' logs with gh (gh pr checks, then gh run view --log-failed), reproduce locally where you can, fix the cause, and push one commit. Don't skip, disable or weaken a check to make it pass.",
      "- Review feedback: fix what is clear and actionable, then reply on its thread with a comment that starts with 🤖. Ask the owner in this chat when feedback is ambiguous, conflicts with other feedback, or changes the scope.",
      "- Merge conflicts or behind its base: update the branch from its base. Never force-push unless the owner says so.",
      "- After three failed attempts at the same check, stop and tell the owner in this chat what you tried.",
      "- Ready to merge: tell the owner. Don't merge it or turn on auto-merge unless they ask.",
      "- Merged or closed: say so in this chat, then remove this watch with watch_remove and this Interest with interest_remove.",
      "",
      "Post a short note in this chat after each push saying what you changed and why.",
    ].join("\n"),
  };
}

/** The agent's live watch of the pull request, if it has one: one that is
 * paused, whose run ended, or whose Interest is gone wakes nobody. */
export function activeWatch(agent: Agent, watchId: string) {
  const object = agent.attention[watchSlug(watchId)];
  const value = object?.value;
  return value?.type === "source" &&
    value.enabled &&
    agent.attention[interestSlug(value.interest_id)]?.value.type ===
      "interest" &&
    !interestPaused(agent.attention, value.interest_id) &&
    !sourceCompleted(agent.sourceRuns, object)
    ? object
    : undefined;
}

/** Whether `watch` is the one auto-fix makes for the Solo chat `channel`:
 * for auto-fix's Interest, waking at the chat's top level. A watch the agent
 * keeps for another job may only report, so it isn't auto-fix. */
export function isAutoFix(
  watch: AttentionObject,
  watchId: string,
  channel: string,
) {
  const value = watch.value;
  return (
    value.type === "source" &&
    value.interest_id === autoFixInterestId(watchId) &&
    value.channel === channel &&
    !value.root
  );
}

/** The change that turns auto-fix on for `agent`, replacing a watch that
 * ended or was paused. */
export function enableAutoFix(
  agent: Agent,
  watchId: string,
  input: Readonly<{ url: string; label: string; channel: string }>,
): AgentChange {
  const interestId = autoFixInterestId(watchId);
  const watch: SourceWatch = {
    type: "source",
    interest_id: interestId,
    name: `Auto-fix ${input.label}`,
    ...subscription({
      agent: agent.key,
      url: input.url,
      channel: input.channel,
      wakes: 0,
    }),
  };
  const prior = agent.attention[watchSlug(watchId)];
  const expected: Record<string, AttentionObject> = prior
    ? { [watchSlug(watchId)]: prior }
    : {};
  return {
    attention: {
      [interestSlug(interestId)]: autoFixInterest(input.url, input.label),
      [watchSlug(watchId)]: watch,
    },
    attentionExpected: expected,
  };
}

/** The change that turns auto-fix off: the watch goes, and the Interest
 * auto-fix made goes with it once nothing else uses it. An Interest the
 * agent made stays. */
export function disableAutoFix(agent: Agent, watchId: string): AgentChange {
  const slug = watchSlug(watchId);
  const current = agent.attention[slug];
  if (!current) return {};
  const ours = autoFixInterestId(watchId);
  const used = Object.values(agent.attention).some(
    (object) =>
      object.slug !== slug &&
      object.value.type !== "interest" &&
      object.value.interest_id === ours,
  );
  const attention: Record<string, AttentionValue | null> = { [slug]: null };
  if (agent.attention[interestSlug(ours)] && !used)
    attention[interestSlug(ours)] = null;
  return { attention, attentionExpected: { [slug]: current } };
}
