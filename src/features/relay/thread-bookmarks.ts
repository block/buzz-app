/** The viewer's private thread bookmarks: one self-encrypted sidebar
 * coordinate, keyed by thread root. See docs/thread-bookmarks.md. */
export const THREAD_BOOKMARKS_COORDINATE = "thread-bookmarks";
export const THREAD_BOOKMARK_LIMIT = 500;
/** The longest bookmark title (and workspace id) the record accepts. */
export const THREAD_BOOKMARK_TEXT_LIMIT = 256;
const TEXT_LIMIT = THREAD_BOOKMARK_TEXT_LIMIT;

export type ThreadBookmark = Readonly<{
  rootId: string;
  channelId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** The workspace it is filed in; absent when unfiled. */
  workspace?: string;
  /** When the bookmarked message is itself a reply: the root of the thread
   * it replies in. Its subthread's replies are posted in that thread. */
  threadRootId?: string;
}>;

export type ThreadBookmarkEdit =
  | Readonly<{
      kind: "add";
      channelId: string;
      rootId: string;
      title: string;
      threadRootId?: string | undefined;
    }>
  | Readonly<{ kind: "rename"; rootId: string; title: string }>
  | Readonly<{ kind: "remove"; rootId: string }>
  | Readonly<{ kind: "file"; rootId: string; workspace: string | null }>;

const hex64 = /^[0-9a-f]{64}$/;
const text = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= TEXT_LIMIT;
const time = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const fields = new Set([
  "channel",
  "title",
  "createdAt",
  "updatedAt",
  "workspace",
  "thread",
]);

/** Parse a decoded record. Throws on anything the host signer would reject. */
export function parseThreadBookmarks(value: unknown): ThreadBookmark[] {
  const invalid = () => new Error("Invalid thread bookmarks record");
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw invalid();
  const { version, bookmarks, ...rest } = value as Record<string, unknown>;
  if (
    version !== 1 ||
    Object.keys(rest).length ||
    !bookmarks ||
    typeof bookmarks !== "object" ||
    Array.isArray(bookmarks)
  )
    throw invalid();
  const entries = Object.entries(bookmarks as Record<string, unknown>);
  if (entries.length > THREAD_BOOKMARK_LIMIT) throw invalid();
  return entries.map(([rootId, raw]) => {
    if (!hex64.test(rootId) || !raw || typeof raw !== "object") throw invalid();
    const entry = raw as Record<string, unknown>;
    if (
      Object.keys(entry).some((key) => !fields.has(key)) ||
      !text(entry.channel) ||
      !text(entry.title) ||
      !time(entry.createdAt) ||
      !time(entry.updatedAt) ||
      (entry.workspace !== undefined && !text(entry.workspace)) ||
      (entry.thread !== undefined &&
        (typeof entry.thread !== "string" || !hex64.test(entry.thread)))
    )
      throw invalid();
    return Object.freeze({
      rootId,
      channelId: entry.channel,
      title: entry.title,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      ...(entry.workspace !== undefined
        ? { workspace: entry.workspace as string }
        : {}),
      ...(entry.thread !== undefined
        ? { threadRootId: entry.thread as string }
        : {}),
    });
  });
}

export function validThreadBookmarkEdit(edit: ThreadBookmarkEdit): boolean {
  if (!hex64.test(edit.rootId)) return false;
  switch (edit.kind) {
    case "add":
      return (
        text(edit.channelId) &&
        text(edit.title.trim()) &&
        (edit.threadRootId === undefined ||
          (hex64.test(edit.threadRootId) && edit.threadRootId !== edit.rootId))
      );
    case "rename":
      return text(edit.title.trim());
    case "remove":
      return true;
    case "file":
      return edit.workspace === null || text(edit.workspace);
  }
}

/** Apply one edit to a decoded record. Returns `current` itself when the edit
 * changes nothing, so a repeated edit writes nothing. */
export function editThreadBookmarks(
  current: Record<string, unknown>,
  edit: ThreadBookmarkEdit,
  now = Date.now(),
): Record<string, unknown> {
  const bookmarks = current.bookmarks as Record<
    string,
    Record<string, unknown>
  >;
  const previous = Object.hasOwn(bookmarks, edit.rootId)
    ? bookmarks[edit.rootId]
    : undefined;
  const updatedAt = Math.max(now, Number(previous?.updatedAt ?? 0) + 1);
  const put = (entry: Record<string, unknown> | undefined) => {
    const { [edit.rootId]: _, ...others } = bookmarks;
    return {
      ...current,
      bookmarks: entry ? { ...others, [edit.rootId]: entry } : others,
    };
  };
  switch (edit.kind) {
    case "add":
      // Bookmarking an existing bookmark keeps its title and filing.
      if (previous) return current;
      if (Object.keys(bookmarks).length >= THREAD_BOOKMARK_LIMIT)
        throw new Error(
          `You can keep up to ${THREAD_BOOKMARK_LIMIT} bookmarks.`,
        );
      return put({
        channel: edit.channelId,
        title: edit.title.trim(),
        createdAt: now,
        updatedAt,
        ...(edit.threadRootId ? { thread: edit.threadRootId } : {}),
      });
    case "rename": {
      const title = edit.title.trim();
      if (!previous || previous.title === title) return current;
      return put({ ...previous, title, updatedAt });
    }
    case "remove":
      return previous ? put(undefined) : current;
    case "file": {
      if (!previous || (previous.workspace ?? null) === edit.workspace)
        return current;
      const { workspace: _, ...rest } = previous;
      return put({
        ...rest,
        ...(edit.workspace === null ? {} : { workspace: edit.workspace }),
        updatedAt,
      });
    }
  }
}

/** Whether a read-back record shows the edit took effect. */
export function confirmsThreadBookmarkEdit(
  current: Record<string, unknown>,
  edit: ThreadBookmarkEdit,
): boolean {
  const entry = (current.bookmarks as Record<string, Record<string, unknown>>)[
    edit.rootId
  ];
  switch (edit.kind) {
    case "add":
      return entry !== undefined;
    case "rename":
      return entry?.title === edit.title.trim();
    case "remove":
      return entry === undefined;
    case "file":
      return (
        entry !== undefined && (entry.workspace ?? null) === edit.workspace
      );
  }
}
