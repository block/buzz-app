import type { ChannelWindow } from "../relay/contracts";
import type { RelaySession } from "../relay/session";
import { linkedMessage } from "./linked-message";

/** Where an exact message open without a thread hint shows its message. Only a
 * top-level message with no replies, found in a fresh window, stays in the
 * channel timeline; a root with replies opens its thread. */
export function placeExactOpening(
  window: ChannelWindow,
  messageId: string,
): Readonly<{ inTimeline: boolean; rootId?: string }> {
  const root =
    window.status === "ready" && window.freshness !== "cached"
      ? window.rows.find((row) => row.id === messageId && !row.threadRootId)
      : undefined;
  return root
    ? { inTimeline: root.replyCount === 0, rootId: root.id }
    : { inTimeline: false };
}

/** Whether the relay counts replies to a top-level message, read by itself
 * rather than through the channel's history. False when it can't tell. */
export function readHasReplies(
  session: Pick<RelaySession, "thread">,
  channelId: string,
  messageId: string,
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    let view: ReturnType<RelaySession["thread"]>;
    try {
      view = session.thread(channelId, messageId, { exact: true });
    } catch {
      resolve(false);
      return;
    }
    const finish = (replies: boolean) => {
      stop();
      signal.removeEventListener("abort", cancel);
      view.dispose();
      resolve(replies);
    };
    const cancel = () => finish(false);
    const stop = view.subscribe(() => {
      const { message, ready, stopped } = linkedMessage(
        view.snapshot(),
        messageId,
      );
      if (ready && message)
        finish(!message.threadRootId && message.replyCount > 0);
      else if (stopped) finish(false);
    });
    signal.addEventListener("abort", cancel, { once: true });
    void view.refresh().catch(cancel);
  });
}

/** How a row that knows no thread root opens its message: a top-level message
 * is found in the conversation's history before its replies place it; a reply
 * whose root is unknown is left to the thread reader. */
export const rootlessOpening = (item: { rootUnknown?: true | undefined }) =>
  item.rootUnknown ? {} : { context: "message" as const };
