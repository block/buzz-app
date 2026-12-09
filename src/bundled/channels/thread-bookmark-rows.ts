import type { ChannelSummary } from "../../features/relay/contracts";
import type { SidebarPreferences } from "../../features/relay/sidebar-preferences";
import type { ThreadBookmark } from "../../features/relay/thread-bookmarks";

/** A bookmarked thread's sidebar row. See docs/thread-bookmarks.md. */
export type BookmarkSidebarRow = Readonly<{
  kind: "bookmark";
  bookmark: ThreadBookmark;
  /** The channel or DM the thread is in. */
  channel: ChannelSummary;
  /** The thread unread and Forward key on: a reply's thread, else its own. */
  threadRootId: string;
  /** Thread activity, in Unix seconds like `ChannelSummary.lastActivityAt`. */
  activityAt: number;
  unread: boolean;
  /** A reply in the thread needs you (mention or followed reply). */
  needsYou: boolean;
}>;

/** One sidebar row: a channel (or DM, Solo chat, forum) or a bookmark. */
export type SidebarListRow<T extends ChannelSummary = ChannelSummary> =
  | Readonly<{ kind: "channel"; channel: T }>
  | BookmarkSidebarRow;

/** Which conversations can hold a bookmarked thread. Solo chats can't. */
export function bookmarkChannel(channel: ChannelSummary | undefined) {
  return (
    !!channel &&
    !channel.archived &&
    (channel.channelType === "stream" ||
      channel.channelType === "forum" ||
      channel.channelType === "dm")
  );
}

/** Its home: Direct messages for a DM thread, Team for any other. */
export function bookmarkHome(channel: ChannelSummary) {
  return channel.channelType === "dm" ? "dms" : "channels";
}

/** The drag kind: a bookmark drops into workspaces and its own home only. */
export function bookmarkRowKind(channel: ChannelSummary) {
  return channel.channelType === "dm"
    ? ("dm-thread" as const)
    : ("thread" as const);
}

/** Bookmarks drag under their own ids, apart from channel ids. */
export const BOOKMARK_DRAG_PREFIX = "bookmark:";

/** The section a bookmark shows in: its workspace while that exists, else
 * its home. Favorites holds channels only. */
export function bookmarkSection(
  bookmark: ThreadBookmark,
  channel: ChannelSummary,
  preferences: SidebarPreferences | undefined,
) {
  return bookmark.workspace &&
    preferences?.sections.some(({ id }) => id === bookmark.workspace)
    ? `group:${bookmark.workspace}`
    : bookmarkHome(channel);
}

/**
 * Thread activity for Recent and the Active filter, without a relay query:
 * the latest reply unread evidence retains for the thread (bookmarking
 * follows it, so its replies are in scope), counted at least from when it
 * was bookmarked, as a channel's activity counts at least from its creation.
 * The root's own time isn't retained, so a reply-less thread sorts by its
 * bookmark time.
 */
export function bookmarkActivityAt(
  bookmark: ThreadBookmark,
  latestReplyAt: number | undefined,
) {
  const bookmarkedAt = Math.floor(bookmark.createdAt / 1000);
  return latestReplyAt === undefined
    ? bookmarkedAt
    : Math.max(latestReplyAt, bookmarkedAt);
}

function compareTitle(a: string, b: string) {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
}

function channelAt(channel: ChannelSummary) {
  return channel.lastActivityAt !== undefined && channel.createdAt !== undefined
    ? Math.max(channel.lastActivityAt, channel.createdAt)
    : (channel.lastActivityAt ?? channel.createdAt);
}

/**
 * Mixes a section's bookmarks into its already ordered channel rows by the
 * section's sort: Recent by activity, A–Z by title. Channel rows keep their
 * relative order (which unreads-first may have changed), and each bookmark
 * lands before the first channel it sorts ahead of. A plugin sort can't rank
 * bookmarks, so they follow its rows.
 */
export function mixBookmarkRows<T extends ChannelSummary>(
  channels: readonly T[],
  bookmarks: readonly BookmarkSidebarRow[],
  mode: string,
): SidebarListRow<T>[] {
  const rows: SidebarListRow<T>[] = channels.map((channel) => ({
    kind: "channel",
    channel,
  }));
  if (!bookmarks.length) return rows;
  const recent = mode === "recent";
  const alpha = mode === "alpha";
  const sorted = [...bookmarks].sort((a, b) =>
    recent && a.activityAt !== b.activityAt
      ? b.activityAt - a.activityAt
      : compareTitle(a.bookmark.title, b.bookmark.title) ||
        a.bookmark.rootId.localeCompare(b.bookmark.rootId),
  );
  if (!recent && !alpha) return [...rows, ...sorted];
  const ahead = (bookmark: BookmarkSidebarRow, channel: T) => {
    if (alpha) return compareTitle(bookmark.bookmark.title, channel.name) < 0;
    const at = channelAt(channel);
    return at === undefined || bookmark.activityAt > at;
  };
  const mixed: SidebarListRow<T>[] = [];
  let next = 0;
  for (const row of rows) {
    while (
      next < sorted.length &&
      row.kind === "channel" &&
      ahead(sorted[next] as BookmarkSidebarRow, row.channel)
    )
      mixed.push(sorted[next++] as BookmarkSidebarRow);
    mixed.push(row);
  }
  return [...mixed, ...sorted.slice(next)];
}
