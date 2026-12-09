import { expect, it } from "vitest";
import type { ChannelSummary } from "../../features/relay/contracts";
import {
  bookmarkActivityAt,
  mixBookmarkRows,
  type BookmarkSidebarRow,
} from "./thread-bookmark-rows";

const channel = (id: string, lastActivityAt: number): ChannelSummary => ({
  id,
  name: id,
  channelType: "stream",
  lastActivityAt,
});
const bookmark = (
  title: string,
  activityAt: number,
  home = channel("home", 0),
): BookmarkSidebarRow => ({
  kind: "bookmark",
  bookmark: {
    rootId: title.padEnd(64, "0"),
    channelId: home.id,
    title,
    createdAt: 0,
    updatedAt: 0,
  },
  channel: home,
  threadRootId: title.padEnd(64, "0"),
  activityAt,
  unread: false,
  needsYou: false,
});
const names = (rows: ReturnType<typeof mixBookmarkRows>) =>
  rows.map((row) =>
    row.kind === "bookmark" ? row.bookmark.title : row.channel.name,
  );

it("sorts a bookmark by its thread's activity, not its channel's", () => {
  // The thread's channel is the busiest, but the thread itself is quiet.
  const busy = channel("busy", 300);
  const rows = [busy, channel("calm", 200)];
  expect(
    names(mixBookmarkRows(rows, [bookmark("quiet", 100, busy)], "recent")),
  ).toEqual(["busy", "calm", "quiet"]);
  expect(
    names(mixBookmarkRows(rows, [bookmark("lively", 250, busy)], "recent")),
  ).toEqual(["busy", "lively", "calm"]);
});

it("sorts bookmarks by title among channel names A–Z", () => {
  const rows = [channel("alpha", 0), channel("gamma", 0)];
  expect(
    names(
      mixBookmarkRows(rows, [bookmark("Zed", 0), bookmark("beta", 0)], "alpha"),
    ),
  ).toEqual(["alpha", "beta", "gamma", "Zed"]);
});

it("counts a thread's activity at least from when it was bookmarked", () => {
  const saved = bookmark("saved", 0).bookmark;
  const at = { ...saved, createdAt: 50_000 };
  expect(bookmarkActivityAt(at, undefined)).toBe(50);
  expect(bookmarkActivityAt(at, 20)).toBe(50);
  expect(bookmarkActivityAt(at, 90)).toBe(90);
});
