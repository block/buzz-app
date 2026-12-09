import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { ChannelSummary } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import type { SidebarPreferences } from "../../features/relay/sidebar-preferences";
import type { ThreadBookmarksState } from "../../features/relay/thread-bookmarks-store";
import { rowUnread } from "../../features/relay/unread";
import {
  bookmarkActivityAt,
  bookmarkChannel,
  bookmarkSection,
  type BookmarkSidebarRow,
} from "./thread-bookmark-rows";

const noBookmarks: ThreadBookmarksState = Object.freeze({
  status: "idle",
  bookmarks: [],
});
const idleBookmarks = () => noBookmarks;
const noSubscribe = () => () => {};
const none: ReadonlyMap<string, readonly BookmarkSidebarRow[]> = new Map();

/**
 * The viewer's bookmarks for this community's sidebar, by section key. Only
 * threads in conversations on the roster show, so another community's
 * bookmarks and ones you can no longer open stay out. Activity and unread
 * come from unread's thread evidence, so rows add no relay reads.
 */
export function useBookmarkRows(
  session: RelaySession,
  channels: readonly ChannelSummary[],
  preferences: SidebarPreferences | undefined,
  enabled: boolean,
): ReadonlyMap<string, readonly BookmarkSidebarRow[]> {
  const store = enabled ? session.threadBookmarks : undefined;
  useEffect(() => store?.ensure(), [store]);
  const state = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.snapshot ?? idleBookmarks,
  );
  const listed = useMemo(() => {
    const byId = new Map(channels.map((channel) => [channel.id, channel]));
    return state.bookmarks.flatMap((bookmark) => {
      const channel = byId.get(bookmark.channelId);
      return bookmarkChannel(channel) && channel
        ? [
            {
              bookmark,
              channel,
              threadRootId: bookmark.threadRootId ?? bookmark.rootId,
            },
          ]
        : [];
    });
  }, [channels, state.bookmarks]);
  const unread = session.unread;
  const muted = preferences?.muted;
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = listed.map(({ channel, threadRootId }) =>
        unread.subscribe(
          { kind: "thread", channelId: channel.id, rootId: threadRootId },
          listener,
        ),
      );
      return () => {
        for (const stop of stops) stop();
      };
    },
    [listed, unread],
  );
  // A string, so an unrelated unread change doesn't re-render the sidebar.
  const evidence = useSyncExternalStore(
    subscribe,
    useCallback(
      () =>
        JSON.stringify(
          listed.map(({ channel, threadRootId }) => {
            const snapshot = unread.snapshot({
              kind: "thread",
              channelId: channel.id,
              rootId: threadRootId,
            });
            return [
              snapshot.latestMessage?.createdAt ?? null,
              rowUnread(
                snapshot,
                channel.channelType === "dm",
                !!muted?.includes(channel.id),
              ),
              (snapshot.attentionCount ?? 0) > 0,
            ];
          }),
        ),
      [listed, unread, muted],
    ),
  );
  return useMemo(() => {
    if (!listed.length) return none;
    const facts = JSON.parse(evidence) as [number | null, boolean, boolean][];
    const sections = new Map<string, BookmarkSidebarRow[]>();
    listed.forEach(({ bookmark, channel, threadRootId }, index) => {
      const [latest, isUnread, needsYou] = facts[index] ?? [null, false, false];
      const key = bookmarkSection(bookmark, channel, preferences);
      const row: BookmarkSidebarRow = {
        kind: "bookmark",
        bookmark,
        channel,
        threadRootId,
        activityAt: bookmarkActivityAt(bookmark, latest ?? undefined),
        unread: isUnread,
        needsYou,
      };
      const rows = sections.get(key);
      if (rows) rows.push(row);
      else sections.set(key, [row]);
    });
    return sections;
  }, [listed, evidence, preferences]);
}

/** A section's bookmarks under its filter: Unreads keeps unread threads,
 * Active keeps threads active within the window. The open one stays. */
export function filterBookmarkRows(
  rows: readonly BookmarkSidebarRow[],
  mode: string | undefined,
  windowSeconds: number,
  open: (row: BookmarkSidebarRow) => boolean,
  now: number,
) {
  if (mode !== "unreads" && mode !== "active") return rows;
  return rows.filter(
    (row) =>
      open(row) ||
      (mode === "unreads"
        ? row.unread || row.needsYou
        : (row.activityAt + windowSeconds) * 1000 > now),
  );
}
