import type {
  LocalAgentSource,
  LocalWork,
  LocalWorkState,
} from "../agents/local-activity";
import type { OpenTarget } from "../navigation/targets";
import { localWorkRoot } from "../agents/local-activity";
import { plainText, shortText } from "../markdown/plain-text";

const completed = (state: LocalWorkState) =>
  state === "done" || state === "error";
const eligible = (work: LocalWork) =>
  completed(work.state) &&
  !!work.soloChat &&
  (work.state === "error" ||
    !work.syntheticMessage ||
    !!work.hasUserVisibleReply);
const keyOf = (work: LocalWork) =>
  JSON.stringify([work.scope, work.agent, work.messageId]);

export const completionSourceKey = (
  work: Pick<LocalWork, "agent" | "messageId" | "state" | "startedAt">,
) => `${work.agent}:${work.messageId}:${work.startedAt}:${work.state}`;

export function completionTarget(
  work: LocalWork,
  scope: { viewer: string; communityOrigin: string } | undefined,
): OpenTarget | undefined {
  if (!scope) return;
  const messageId = work.syntheticMessage
    ? localWorkRoot(work)
    : work.messageId;
  return {
    version: 1,
    kind: "conversation",
    scope,
    channelId: work.channelId,
    ...(work.thread ? { threadRootId: work.threadRootId } : {}),
    ...(messageId ? { messageId } : {}),
  };
}

type CompletionCopy = Pick<
  LocalWork,
  "state" | "error" | "conversationName" | "replyPreview"
>;

/** The agent's latest reply for people, flattened as a message alert shows it. */
function replyText(work: Pick<LocalWork, "state" | "replyPreview">) {
  if (work.state !== "done" || !work.replyPreview) return;
  return plainText(work.replyPreview) || undefined;
}

/** Like a message alert: who posted it, then the start of what they said. */
export function completionTitle(
  agentName: string,
  work: Pick<LocalWork, "state" | "replyPreview">,
) {
  if (work.state === "error") return `${agentName} encountered an error`;
  return replyText(work) ? agentName : `${agentName} is done`;
}

export function completionBody(work: CompletionCopy) {
  const reply = replyText(work);
  if (reply) return reply;
  const destination = work.conversationName
    ? `View in ${work.conversationName}`
    : "View conversation";
  return work.state === "error" && work.error
    ? `${destination} · ${work.error}`
    : destination;
}

export function completionToast(agentName: string, work: CompletionCopy) {
  const reply = replyText(work);
  if (reply) return `${agentName}: ${shortText(reply, 120)}`;
  const title = completionTitle(agentName, work);
  return work.conversationName ? `${title} in ${work.conversationName}` : title;
}

export function shouldShowForegroundCompletion(state: {
  developmentPaused: boolean;
  preferences: {
    enabled: boolean;
    categories: Readonly<Record<string, boolean>>;
  };
}) {
  return (
    !state.developmentPaused &&
    state.preferences.enabled &&
    state.preferences.categories.agent !== false
  );
}

export function isViewingCompletedWork(
  active: OpenTarget,
  completed: OpenTarget,
) {
  return (
    active.kind === "conversation" &&
    completed.kind === "conversation" &&
    active.scope.viewer === completed.scope.viewer &&
    active.scope.communityOrigin === completed.scope.communityOrigin &&
    active.channelId === completed.channelId &&
    active.threadRootId === completed.threadRootId
  );
}

/** One completion observer over the app-owned local work lifecycle. */
export function bindAgentCompletionNotifications(
  activity: LocalAgentSource,
  options: {
    focused(): boolean | Promise<boolean>;
    target(work: LocalWork): OpenTarget | undefined;
    active(): OpenTarget;
    desktop(work: LocalWork, target: OpenTarget): void;
    foreground(work: LocalWork, target: OpenTarget): void;
  },
) {
  let previous = new Map(
    activity
      .work()
      .filter(eligible)
      .map((work) => [keyOf(work), work.startedAt] as const),
  );
  let disposed = false;
  const stop = activity.subscribeWork(() => {
    const next = new Map<string, number>();
    for (const work of activity.work()) {
      if (!eligible(work)) continue;
      const key = keyOf(work);
      next.set(key, work.startedAt);
      if (previous.get(key) === work.startedAt) continue;
      const target = options.target(work);
      if (!target) continue;
      const present = (focused: boolean) => {
        if (disposed) return;
        const current = activity
          .work()
          .find(
            (item) => keyOf(item) === key && item.startedAt === work.startedAt,
          );
        if (!current || current.state !== work.state || !eligible(current))
          return;
        if (!focused) options.desktop(current, target);
        else if (!isViewingCompletedWork(options.active(), target))
          options.foreground(current, target);
      };
      const focused = options.focused();
      if (typeof focused === "boolean") present(focused);
      else void focused.then(present, () => present(false));
    }
    previous = next;
  });
  return () => {
    disposed = true;
    stop();
  };
}
