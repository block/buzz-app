import type { ThreadBookmark, ThreadBookmarkEdit } from "./thread-bookmarks";

export type ThreadBookmarksState = Readonly<{
  status: "idle" | "loading" | "ready" | "error";
  bookmarks: readonly ThreadBookmark[];
  error?: string;
}>;

export type ThreadBookmarks = Readonly<{
  snapshot(): ThreadBookmarksState;
  subscribe(listener: () => void): () => void;
  /** Start the first read if none has run. */
  ensure(): void;
  /** Read again, for example after another device changed them. */
  invalidate(): void;
  /** `threadRootId` is the thread a reply is in, when bookmarking a reply. */
  add(
    channelId: string,
    rootId: string,
    title: string,
    threadRootId?: string,
  ): Promise<void>;
  rename(rootId: string, title: string): Promise<void>;
  remove(rootId: string): Promise<void>;
  /** File into a workspace, or unfile with null. */
  setWorkspace(rootId: string, workspace: string | null): Promise<void>;
}>;

/** Session-owned bookmarks. Writes run one at a time, so each read-modify-write
 * starts from the previous one's confirmed record. */
export function createThreadBookmarks(options: {
  read(signal: AbortSignal): Promise<ThreadBookmark[]>;
  write(
    edit: ThreadBookmarkEdit,
    signal: AbortSignal,
  ): Promise<ThreadBookmark[]>;
  signal: AbortSignal;
}): ThreadBookmarks {
  let state: ThreadBookmarksState = { status: "idle", bookmarks: [] };
  const listeners = new Set<() => void>();
  const publish = (next: ThreadBookmarksState) => {
    state = Object.freeze(next);
    for (const listener of listeners) listener();
  };
  const bounded = (ms: number) =>
    AbortSignal.any([options.signal, AbortSignal.timeout(ms)]);
  let generation = 0;
  const load = () => {
    const current = ++generation;
    if (state.status !== "loading")
      publish({ status: "loading", bookmarks: state.bookmarks });
    options.read(bounded(10_000)).then(
      (bookmarks) => {
        if (current === generation) publish({ status: "ready", bookmarks });
      },
      (error: unknown) => {
        if (current !== generation || options.signal.aborted) return;
        publish({
          status: "error",
          bookmarks: state.bookmarks,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
  };
  let writes = Promise.resolve();
  const change = (edit: ThreadBookmarkEdit) => {
    const next = writes.then(async () => {
      const bookmarks = await options.write(edit, bounded(20_000));
      // A confirmed write supersedes any read still in flight.
      generation++;
      publish({ status: "ready", bookmarks });
    });
    writes = next.catch(() => {});
    return next;
  };
  return Object.freeze({
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ensure() {
      if (state.status === "idle") load();
    },
    invalidate() {
      if (state.status !== "idle") load();
    },
    add: (
      channelId: string,
      rootId: string,
      title: string,
      threadRootId?: string,
    ) => change({ kind: "add", channelId, rootId, title, threadRootId }),
    rename: (rootId: string, title: string) =>
      change({ kind: "rename", rootId, title }),
    remove: (rootId: string) => change({ kind: "remove", rootId }),
    setWorkspace: (rootId: string, workspace: string | null) =>
      change({ kind: "file", rootId, workspace }),
  });
}
