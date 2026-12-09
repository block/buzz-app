import { describe, expect, it } from "vitest";
import {
  confirmsThreadBookmarkEdit,
  editThreadBookmarks,
  parseThreadBookmarks,
  THREAD_BOOKMARK_LIMIT,
  validThreadBookmarkEdit,
} from "./thread-bookmarks";

const root = "a".repeat(64);
const other = "b".repeat(64);
const empty = { version: 1, bookmarks: {} };

describe("thread bookmarks record", () => {
  it("round-trips an added, filed and renamed bookmark", () => {
    const added = editThreadBookmarks(
      empty,
      {
        kind: "add",
        channelId: "c1",
        rootId: root,
        title: "  Launch  ",
        threadRootId: other,
      },
      100,
    );
    const filed = editThreadBookmarks(
      added,
      { kind: "file", rootId: root, workspace: "w1" },
      100,
    );
    const renamed = editThreadBookmarks(
      filed,
      { kind: "rename", rootId: root, title: "Launch plan" },
      50,
    );
    expect(parseThreadBookmarks(JSON.parse(JSON.stringify(renamed)))).toEqual([
      {
        rootId: root,
        channelId: "c1",
        title: "Launch plan",
        createdAt: 100,
        updatedAt: 102,
        workspace: "w1",
        threadRootId: other,
      },
    ]);
    const unfiled = editThreadBookmarks(
      renamed,
      { kind: "file", rootId: root, workspace: null },
      200,
    );
    expect(parseThreadBookmarks(unfiled)[0]).not.toHaveProperty("workspace");
  });

  it("writes nothing for an edit that changes nothing", () => {
    const added = editThreadBookmarks(empty, {
      kind: "add",
      channelId: "c1",
      rootId: root,
      title: "Launch",
    });
    for (const edit of [
      { kind: "add", channelId: "c2", rootId: root, title: "Other" },
      { kind: "rename", rootId: root, title: "Launch" },
      { kind: "file", rootId: root, workspace: null },
      { kind: "rename", rootId: other, title: "Missing" },
      { kind: "remove", rootId: other },
    ] as const)
      expect(editThreadBookmarks(added, edit)).toBe(added);
  });

  it("removes only the named bookmark and confirms each edit", () => {
    let record: Record<string, unknown> = empty;
    for (const rootId of [root, other])
      record = editThreadBookmarks(record, {
        kind: "add",
        channelId: "c1",
        rootId,
        title: "T",
      });
    const remove = { kind: "remove", rootId: root } as const;
    expect(confirmsThreadBookmarkEdit(record, remove)).toBe(false);
    const removed = editThreadBookmarks(record, remove);
    expect(confirmsThreadBookmarkEdit(removed, remove)).toBe(true);
    expect(parseThreadBookmarks(removed).map((b) => b.rootId)).toEqual([other]);
  });

  it("refuses a bookmark past the limit", () => {
    const bookmarks = Object.fromEntries(
      Array.from({ length: THREAD_BOOKMARK_LIMIT }, (_, i) => [
        i.toString(16).padStart(64, "0"),
        { channel: "c", title: "t", createdAt: 1, updatedAt: 1 },
      ]),
    );
    expect(() =>
      editThreadBookmarks(
        { version: 1, bookmarks },
        { kind: "add", channelId: "c", rootId: root, title: "t" },
      ),
    ).toThrow();
  });

  it("rejects records and edits the host signer would refuse", () => {
    const entry = { channel: "c", title: "t", createdAt: 1, updatedAt: 1 };
    for (const value of [
      { version: 2, bookmarks: {} },
      { version: 1, bookmarks: {}, extra: 1 },
      { version: 1, bookmarks: { [root.toUpperCase()]: entry } },
      { version: 1, bookmarks: { [root]: { ...entry, title: " " } } },
      { version: 1, bookmarks: { [root]: { ...entry, workspace: "" } } },
      { version: 1, bookmarks: { [root]: { ...entry, updatedAt: -1 } } },
      { version: 1, bookmarks: { [root]: { ...entry, unknown: true } } },
      { version: 1, bookmarks: { [root]: { ...entry, thread: "short" } } },
    ])
      expect(() => parseThreadBookmarks(value)).toThrow();
    expect(
      validThreadBookmarkEdit({
        kind: "add",
        channelId: "c",
        rootId: root,
        title: "x".repeat(257),
      }),
    ).toBe(false);
    expect(
      validThreadBookmarkEdit({
        kind: "file",
        rootId: "short",
        workspace: null,
      }),
    ).toBe(false);
  });
});
