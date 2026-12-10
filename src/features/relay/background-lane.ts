/** How long live evidence for a conversation that is not shown may wait before
 * its subscribers hear of it. Shown conversations are told at once. */
export const BACKGROUND_MS = 250;

/** A store that folds live evidence into its snapshot and then tells its
 * subscribers. `fold` must be safe to run again with no new evidence. */
export interface LaneStore {
  /** Whether a conversation is shown. */
  shown(channelId: string): boolean;
  fold(): void;
  announce(): void;
}

/** Folds and announces evidence for shown conversations at once. Evidence for
 * any other conversation waits for one shared announcement, so however many
 * agents send it, subscribers hear at most once per BACKGROUND_MS. Reads fold
 * pending evidence first, so they never see an old snapshot. */
export function backgroundLane(store: LaneStore) {
  let stale = false,
    stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(timer);
    timer = undefined;
  }
  function read() {
    if (!stale || stopped) return;
    stale = false;
    store.fold();
  }
  function now() {
    cancel();
    stale = false;
    store.fold();
    store.announce();
  }
  return {
    now,
    read,
    /** Evidence arrived for these conversations. */
    touched(channelIds: Iterable<string | null | undefined>) {
      if (stopped) return;
      for (const id of channelIds) if (id && store.shown(id)) return now();
      stale = true;
      timer ??= setTimeout(() => {
        timer = undefined;
        read();
        store.announce();
      }, BACKGROUND_MS);
    },
    stop() {
      stopped = true;
      cancel();
    },
  };
}

/** The conversations of a batch of relay events. */
export function channelsOf(
  events: readonly { tags: readonly (readonly string[])[] }[],
) {
  return events.map((event) => event.tags.find(([name]) => name === "h")?.[1]);
}
