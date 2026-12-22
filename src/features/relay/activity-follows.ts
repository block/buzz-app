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
/** A focus this soon after the last read only sends: a follow made on another
 * device also arrives live, in its synced NIP-RS choices. */
export const FOLLOWS_READ_FLOOR_MS = 60_000;
/** A choice dated further ahead than this is ignored: the next one, stamped
 * later still, could reach the top of the range, where none can replace it.
 * A day leaves room for a slow clock here. */
const AHEAD_SECONDS = 86_400;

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

/** Whether a failure may clear by itself. The relay's other refusals won't. */
const transient = (error: unknown) =>
  !(error instanceof ActivityReadError) ||
  error.status === 408 ||
  error.status === 429 ||
  error.status >= 500;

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
  /** The time of each choice the relay refused: not sent again this session.
   * One an older replica refused mid-rollout goes out with the next. */
  const refused = new Map<string, number>();
  let after = 0;
  let restart = false;
  let loaded = false;
  /** `known` holds something not yet published, maybe from a read cut short. */
  let changed = true;
  let readAt = Number.NEGATIVE_INFINITY;
  let reading: Promise<void> | undefined;
  let again = false;
  let sending = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const dated = (at: number) => at <= now() / 1000 + AHEAD_SECONDS;
  const learn = (follow: RelayFollow) => {
    if (dated(follow.at)) known.set(keyOf(follow), follow);
  };
  /** From a write's answer, which a read made meanwhile may have passed. */
  const settle = (follow: RelayFollow) => {
    const have = known.get(keyOf(follow));
    const stands =
      have &&
      outdates({ follow: have.follow !== "unfollowed", at: have.at }, follow);
    if (!stands) learn(follow);
  };

  /** `auto` is no choice, but keeps older ones from being sent over it. */
  const publish = () => {
    changed = false;
    choices.setRelay(
      new Map(
        [...known].flatMap(([key, { follow, at }]) =>
          follow === "auto"
            ? []
            : [[key, { follow: follow === "followed", at }]],
        ),
      ),
    );
  };
  /** One timer for both directions: a retry reads, then sends. A refusal for
   * good sends nothing more until a later trigger reads. */
  const retry = (retryAfterMs: number, error?: unknown) => {
    if (closed) return;
    if (!transient(error)) {
      loaded = false;
      readAt = now();
      return;
    }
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
        dated(entry.at) &&
        outdates(entry, known.get(key)) &&
        refused.get(key) !== entry.at,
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
    let sent = false;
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
        sent = true;
        let unknown = false;
        batch.forEach(({ key, intent }, index) => {
          const outcome = result.outcomes[index] ?? "unknown";
          if (outcome === "unknown") unknown = true;
          else if (outcome === "applied")
            settle({ ...intent.target, follow: intent.follow, at: intent.at });
          else refused.set(key, intent.at);
        });
        // A newer choice made elsewhere may have stood instead.
        result.follows.forEach(settle);
        if (result.failed || unknown)
          return retry(result.retryAfterMs, result.error);
      }
      // Only here: a read that works says nothing about a write that fails.
      failures = 0;
    } finally {
      sending = false;
      if (sent && !closed) publish();
      deferred.refresh?.();
    }
  }

  async function pages() {
    if (restart) after = 0;
    restart = false;
    for (let page = 0; page < READ_PAGES; page++) {
      const read = await store.readFollows(after);
      if (closed) return;
      if (read.reset) {
        if (after === 0) break;
        after = 0;
        known.clear();
        refused.clear();
        changed = true;
        continue;
      }
      read.follows.forEach(learn);
      if (read.follows.length) changed = true;
      after = read.next;
      if (!read.more) break;
    }
    loaded = true;
    readAt = now();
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
        retry(
          error instanceof ActivityReadError ? error.retryAfterMs : 0,
          error,
        );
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
    send,
    /** Reads, or only sends right after another read. */
    readIfStale: () =>
      now() - readAt < FOLLOWS_READ_FLOOR_MS ? send() : read(),
    /** The viewer joined a channel. Its earlier choices are behind the
     * position already read, so this reads from the start. */
    joined() {
      restart = true;
      refused.clear();
      // Not before the first read, but also after one refused for good.
      if (Number.isFinite(readAt) || reading) void read();
    },
    dispose() {
      closed = true;
      clearTimeout(timer);
      stop();
    },
  };
}
