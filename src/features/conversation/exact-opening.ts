import type { ChannelWindow } from "../relay/contracts";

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

/** How a row that knows no thread root opens its message: a top-level message
 * is found in the conversation's history before its replies place it; a reply
 * whose root is unknown is left to the thread reader. */
export const rootlessOpening = (item: { rootUnknown?: true | undefined }) =>
  item.rootUnknown ? {} : { context: "message" as const };
