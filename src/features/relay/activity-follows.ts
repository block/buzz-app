/**
 * Keeps the viewer's thread follows and the relay's copy of them the same,
 * per `docs/buzz-v1-activity.md` "What a client does" in block/buzz. The
 * synced NIP-RS choices stay the durable record: each one the relay lacks, or
 * holds an older choice for, is sent as a `set_follow` with its own time. So a
 * follow made now, one made offline, a retry and the first import are the
 * same step, and none can undo a newer choice made elsewhere.
 */

import {
  ACTIVITY_MAX_INTENTS,
  isActivityChannelUuid,
  type ReadIntent,
  type RelayFollow,
} from "./activity-api";
import { carryBackoff } from "./activity-carryover";
import { ActivityReadError, type ActivityStore } from "./activity-store";
import type { FollowEntry } from "./follow-sync";

/** Pages one read takes at most; the next read continues from there. */
const READ_PAGES = 20;

export type FollowChoices = Readonly<{
  /** Synced choices by `channel:root`, without the relay's. */
  entries(): ReadonlyMap<string, FollowEntry>;
  setRelay(entries: ReadonlyMap<string, FollowEntry>): void;
  subscribe(listener: () => void): () => void;
}>;
type Channel = Readonly<{ id: string; dm: boolean }>;
type FollowStore = Pick<
  ActivityStore,
  "supportsFollowSync" | "readFollows" | "carry"
>;

const keyOf = (follow: Pick<RelayFollow, "channelId" | "rootId">) =>
  `${follow.channelId}:${follow.rootId}`;

/** Whether the relay would take this choice over the one it has. */
const outdates = (entry: FollowEntry, relay: RelayFollow | undefined) =>
  !relay ||
  entry.at > relay.at ||
  (entry.at === relay.at && !entry.follow && relay.follow !== "unfollowed");

export function createFollowRelay({
  store,
  choices,
  channels,
  random = Math.random,
  now = Date.now,
}: {
  store: FollowStore;
  choices: FollowChoices;
  /** Channels the viewer is in: the relay refuses a follow anywhere else. */
  channels(): readonly Channel[];
  random?: () => number;
  now?: () => number;
}) {
  const known = new Map<string, RelayFollow>();
  /** The time of each choice the relay answered, applied or refused: not sent
   * again this session. One an older replica refused mid-rollout goes out
   * with the next session. */
  const answered = new Map<string, number>();
  let after = 0;
  let restart = false;
  let loaded = false;
  let readAt = Number.NEGATIVE_INFINITY;
  let reading: Promise<void> | undefined;
  let again = false;
  let sending = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  /** `auto` is no choice, but keeps older ones from being sent over it. */
  const publish = () =>
    choices.setRelay(
      new Map(
        [...known].flatMap(([key, { follow, at }]) =>
          follow === "auto"
            ? []
            : [[key, { follow: follow === "followed", at }]],
        ),
      ),
    );
  /** One timer for both directions: a retry reads, then sends. */
  const retry = (retryAfterMs: number) => {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        timer = undefined;
        void read();
      },
      Math.max(retryAfterMs, carryBackoff(failures++, random)),
    );
  };

  function due() {
    const candidates = [...choices.entries()].filter(
      ([key, entry]) =>
        outdates(entry, known.get(key)) && answered.get(key) !== entry.at,
    );
    if (!candidates.length) return [];
    const member = new Map(channels().map((channel) => [channel.id, channel]));
    return candidates.flatMap(([key, entry]) => {
      const [channelId = "", rootId = ""] = key.split(":");
      const channel = member.get(channelId);
      // An unfollow does not quiet a DM, so the relay takes none there.
      if (!channel || !isActivityChannelUuid(channelId)) return [];
      if (channel.dm && !entry.follow) return [];
      const intent = {
        type: "set_follow",
        target: { channelId, rootId },
        follow: entry.follow ? "followed" : "unfollowed",
        at: entry.at,
      } satisfies ReadIntent;
      return [{ key, intent }];
    });
  }

  /** Sends what the relay lacks, once its own copy has been read. */
  async function send() {
    if (closed || !loaded || sending || timer) return;
    sending = true;
    // One list read after the last batch, not one per batch.
    const deferred: { refresh?: () => void } = {};
    try {
      for (let batch = due(); batch.length && !closed; batch = due()) {
        batch = batch.slice(0, ACTIVITY_MAX_INTENTS);
        const result = await store.carry(
          batch.map(({ intent }) => intent),
          deferred,
        );
        if (closed) return;
        let unknown = false;
        batch.forEach(({ key, intent }, index) => {
          const outcome = result.outcomes[index] ?? "unknown";
          if (outcome === "unknown") {
            unknown = true;
            return;
          }
          answered.set(key, intent.at);
          if (outcome === "applied")
            known.set(key, {
              ...intent.target,
              follow: intent.follow,
              at: intent.at,
            });
        });
        // A newer choice made elsewhere may have stood instead.
        for (const follow of result.follows) known.set(keyOf(follow), follow);
        publish();
        if (result.failed || unknown) return retry(result.retryAfterMs);
        failures = 0;
      }
    } finally {
      sending = false;
      deferred.refresh?.();
    }
  }

  async function pages() {
    if (restart) after = 0;
    restart = false;
    let changed = !loaded;
    for (let page = 0; page < READ_PAGES; page++) {
      const read = await store.readFollows(after);
      if (closed) return;
      if (read.reset) {
        if (after === 0) break;
        after = 0;
        known.clear();
        answered.clear();
        changed = true;
        continue;
      }
      for (const follow of read.follows) known.set(keyOf(follow), follow);
      if (read.follows.length) changed = true;
      after = read.next;
      if (!read.more) break;
    }
    loaded = true;
    readAt = now();
    failures = 0;
    if (changed) publish();
  }

  /** Reads what changed since the last read, or everything the first time,
   * then sends. Calls made meanwhile share one more read. */
  function read(): Promise<void> {
    if (closed || !store.supportsFollowSync || timer) return Promise.resolve();
    if (reading) {
      again = true;
      return reading;
    }
    const run = async () => {
      try {
        do {
          again = false;
          await pages();
        } while (again && !closed);
        void send();
      } catch (error) {
        retry(error instanceof ActivityReadError ? error.retryAfterMs : 0);
      }
    };
    reading = run().finally(() => {
      reading = undefined;
    });
    return reading;
  }

  const stop = choices.subscribe(() => void send());
  return {
    read,
    readIfStale: (minAgeMs: number) =>
      now() - readAt < minAgeMs ? Promise.resolve() : read(),
    /** The viewer's channels changed. A new one's earlier choices are behind
     * the position already read, so `joined` reads from the start. */
    roster(joined: boolean) {
      if (!joined) return void send();
      restart = true;
      answered.clear();
      if (loaded || reading) void read();
    },
    dispose() {
      closed = true;
      clearTimeout(timer);
      stop();
    },
  };
}
