import type { ActivityRow } from "./activity-api";

/** The read position captured on entry. An id compares in rendered order,
 * including within one second. Only an absent id uses the author's clock. */
export type ActivityPosition = Pick<
  ActivityRow,
  "unread" | "unreadFrom" | "readThrough" | "readAt"
>;

export function afterPosition(
  position: ActivityPosition,
  createdAt: number,
  compare: (anchor: string) => number | undefined,
) {
  const id = position.unreadFrom ?? position.readThrough;
  const order = id && compare(id);
  if (typeof order === "number")
    return position.unreadFrom ? order >= 0 : order > 0;
  return position.readAt !== undefined && createdAt >= position.readAt;
}

/** Only the verified page on entry participates. A later mark or arrival
 * must not move the line during this visit. */
export function firstActivityUnread<
  T extends { id: string; createdAt: number },
>(
  position: ActivityPosition,
  rows: readonly T[],
  eligible: (message: T) => boolean,
  historyComplete = true,
) {
  if (!position.unread) return;
  const anchor = position.unreadFrom ?? position.readThrough;
  const at = anchor ? rows.findIndex((row) => row.id === anchor) : -1;
  // Without the anchor, a page entirely at or after the timestamp could
  // begin in the middle of the unread range, even in the same second.
  if (
    at < 0 &&
    !historyComplete &&
    (position.readAt === undefined ||
      (rows[0]?.createdAt ?? Infinity) >= position.readAt)
  )
    return;
  return rows.find(
    (row, index) =>
      eligible(row) &&
      afterPosition(position, row.createdAt, () =>
        at < 0 ? undefined : index - at,
      ),
  )?.id;
}
