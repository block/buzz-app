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

/** Where a device copy shows an exact message while the relay can't confirm
 * it: a top-level message the saved window holds is revealed in the timeline,
 * as it is already on screen. Anything else waits for the relay. */
export function placeSavedOpening(
  window: ChannelWindow,
  messageId: string,
): Readonly<{ inTimeline: true }> | undefined {
  return window.rows.some((row) => row.id === messageId && !row.threadRootId)
    ? { inTimeline: true }
    : undefined;
}
