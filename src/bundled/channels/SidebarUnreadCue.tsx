import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { ChannelSummary } from "../../features/relay/contracts";
import { needsYouChannels } from "../../features/relay/inbox";
import type { RelaySession } from "../../features/relay/session";
import { rowUnread } from "../../features/relay/unread";
import { CountBadge } from "../../shared/design-system/ui/CountBadge";
import styles from "./Channels.module.css";

const UNREAD_DOT = -1;

/** A heading represents its full roster, even when some rows aren't rendered. */
export function SidebarUnreadCue({
  id,
  session,
  rows,
  countNeedsYou = false,
}: {
  id: string;
  session: RelaySession;
  rows: readonly Pick<ChannelSummary, "id" | "channelType">[];
  countNeedsYou?: boolean;
}) {
  const key = JSON.stringify(
    rows.map((row) => [row.id, row.channelType === "dm"]),
  );
  const targets = useMemo(
    () =>
      Array.from(
        new Map(JSON.parse(key) as [string, boolean][]),
        ([channelId, dm]) => ({
          target: { kind: "channel" as const, channelId },
          dm,
        }),
      ),
    [key],
  );
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = targets.map(({ target }) =>
        session.unread.subscribe(target, listener),
      );
      stops.push(session.sidebarPreferences.subscribe(listener));
      if (countNeedsYou) stops.push(session.unread.subscribeInbox(listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [session, targets, countNeedsYou],
  );
  const snapshot = useCallback(() => {
    const preferences = session.sidebarPreferences.snapshot();
    const muted = new Set(
      preferences.cached ? undefined : preferences.data?.muted,
    );
    if (countNeedsYou) {
      const needsYou = needsYouChannels(session.unread.inbox());
      let count = 0;
      for (const {
        target: { channelId },
      } of targets)
        if (needsYou.has(channelId) && !muted.has(channelId)) count++;
      if (count > 0) return count;
    }
    const unread = targets.some(({ target, dm }) =>
      rowUnread(
        session.unread.snapshot(target),
        dm,
        muted.has(target.channelId),
      ),
    );
    return unread ? UNREAD_DOT : 0;
  }, [session, targets, countNeedsYou]);
  const cue = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (cue > 0) {
    const label =
      cue === 1 ? "1 conversation needs you" : `${cue} conversations need you`;
    return (
      <>
        <span id={id} hidden>
          {label}
        </span>
        <CountBadge count={cue} label={label} />
      </>
    );
  }
  return cue === UNREAD_DOT ? (
    <span
      id={id}
      className={`${styles.needsYouDot} ${styles.headingUnreadDot}`}
      role="img"
      title="Unread conversations"
      aria-label="Unread conversations"
    />
  ) : (
    <span id={id} hidden />
  );
}
