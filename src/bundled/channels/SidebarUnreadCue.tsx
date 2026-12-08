import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { ChannelSummary } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import { rowUnread } from "../../features/relay/unread";
import styles from "./Channels.module.css";

/** A heading represents its full roster, even when some rows aren't rendered. */
export function SidebarUnreadCue({
  id,
  session,
  rows,
}: {
  id: string;
  session: RelaySession;
  rows: readonly Pick<ChannelSummary, "id" | "channelType">[];
}) {
  const key = JSON.stringify(
    rows.map((row) => [row.id, row.channelType === "dm"]),
  );
  const targets = useMemo(
    () =>
      (JSON.parse(key) as [string, boolean][]).map(([channelId, dm]) => ({
        target: { kind: "channel" as const, channelId },
        dm,
      })),
    [key],
  );
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = targets.map(({ target }) =>
        session.unread.subscribe(target, listener),
      );
      stops.push(session.sidebarPreferences.subscribe(listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [session, targets],
  );
  const snapshot = useCallback(() => {
    const preferences = session.sidebarPreferences.snapshot();
    const muted = new Set(
      preferences.cached ? undefined : preferences.data?.muted,
    );
    return targets.some(({ target, dm }) =>
      rowUnread(
        session.unread.snapshot(target),
        dm,
        muted.has(target.channelId),
      ),
    );
  }, [session, targets]);
  const unread = useSyncExternalStore(subscribe, snapshot, snapshot);
  return unread ? (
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
