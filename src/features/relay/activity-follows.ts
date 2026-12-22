/**
 * Sends the viewer's thread follows to the relay and keeps a copy of what it
 * holds, per `docs/buzz-v1-activity.md` "What a client does" in block/buzz.
 * One way: the synced NIP-RS choices stay the durable record, and nothing read
 * from the relay is written to them. Each one the relay lacks, or holds an
 * older choice for, is sent as a `set_follow` with its own time, so none can
 * undo a newer choice made elsewhere. One made on this device goes at once.
 * One from another device waits for a read, as the relay usually has it.
 */

import {
  ACTIVITY_MAX_INTENTS,
  isActivityChannelUuid,
  type ReadIntent,
  type RelayFollow,
} from "./activity-api";
import { carryBackoff } from "./activity-carryover";
import { ActivityReadError, type ActivityStore } from "./activity-store";
import { outdates, type FollowEntry, type RelayFollows } from "./follow-sync";

/** Pages one read takes at most; the next read continues from there. */
const READ_PAGES = 20;
/** A focus this soon after the last read does not read again: a follow made on
 * another device also arrives live over NIP-RS, and is read for then. */
export const FOLLOWS_READ_FLOOR_MS = 60_000;
/** A choice dated further ahead than this is ignored: the next one, stamped
 * later still, could reach the top of the range, where none can replace it.
 * A day leaves room for a slow clock here. */
const AHEAD_SECONDS = 86_400;

export type FollowChoices = Readonly<{
  /** Synced choices by `channel:root`, without the relay's. */
  entries(): ReadonlyMap<string, FollowEntry>;
  /** The ones made on this device. */
  own(): ReadonlyMap<string, FollowEntry>;
  setRelay(relay: RelayFollows): void;
  subscribe(listener: () => void): () => void;
}>;
type Channel = Readonly<{ id: string; dm: boolean }>;
type FollowStore = Pick<
  ActivityStore,
  "supportsFollowSync" | "readFollows" | "carry"
>;

const keyOf = (follow: Pick<RelayFollow, "channelId" | "rootId">) =>
  `${follow.channelId}:${follow.rootId}`;
const channelOf = (key: string) => key.slice(0, key.indexOf(":"));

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
  /** Each choice the relay refused: not sent again this session, but for a
   * `blocked` one once its channel is joined. One an older replica called
   * `invalid` mid-rollout goes out with the next session. */
  const refused = new Map<string, { at: number; blocked: boolean }>();
  let after = 0;
  let restart = false;
  let loaded = false;
  /** Something learned is not published yet, maybe from a read cut short. */
  let changed = false;
  /** The relay has been read and lacks nothing it could hold. */
  let settled = false;
  let readAt = Number.NEGATIVE_INFINITY;
  let reading: Promise<void> | undefined;
  let again = false;
  let sending = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const dated = (at: number) => at <= now() / 1000 + AHEAD_SECONDS;
  /** Keeps the newer choice: a read and a write's answer can cross. */
  const learn = (follow: RelayFollow) => {
    const key = keyOf(follow);
    const have = known.get(key);
    const stands =
      have &&
      (have.at > follow.at ||
        (have.at === follow.at &&
          (have.follow === follow.follow || have.follow === "unfollowed")));
    if (stands || !dated(follow.at)) return;
    known.set(key, follow);
    changed = true;
  };
  /** Whether the relay can hold this choice: in a channel the viewer is in,
   * and not a DM, where it takes no unfollow. */
  const holder = () => {
    const dm = new Map(channels().map((channel) => [channel.id, channel.dm]));
    return (key: string, entry: FollowEntry) => {
      const channelId = channelOf(key);
      return (
        dm.get(channelId) === false &&
        isActivityChannelUuid(channelId) &&
        dated(entry.at) &&
        refused.get(key)?.at !== entry.at
      );
    };
  };

  const publish = () => {
    if (!changed) return;
    changed = false;
    choices.setRelay({
      follows: new Map(known),
      ...(settled ? { holds: holder() } : {}),
    });
  };
  const settle = (next: boolean) => {
    if (settled === next) return;
    settled = next;
    changed = true;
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

  /** The choices among `entries` that the relay could hold and lacks. */
  function due(entries: ReadonlyMap<string, FollowEntry>) {
    const candidates = [...entries].filter(([key, entry]) =>
      outdates(entry, known.get(key)),
    );
    if (!candidates.length) return [];
    const holds = holder();
    return candidates.flatMap(([key, entry]) => {
      if (!holds(key, entry)) return [];
      const [channelId = "", rootId = ""] = key.split(":");
      const intent = {
        type: "set_follow",
        target: { channelId, rootId },
        follow: entry.follow ? "followed" : "unfollowed",
        at: entry.at,
      } satisfies ReadIntent;
      return [{ key, intent }];
    });
  }

  /** Sends what the relay lacks of `entries`, once its own copy is read. */
  async function send(entries: FollowChoices["entries"]) {
    if (closed || !loaded || sending || timer) return;
    sending = true;
    // One list read after the last batch, not one per batch.
    const deferred: { refresh?: () => void } = {};
    try {
      for (let batch = due(entries()); batch.length; batch = due(entries())) {
        batch = batch.slice(0, ACTIVITY_MAX_INTENTS);
        const result = await store.carry(
          batch.map(({ intent }) => intent),
          deferred,
        );
        if (closed) return;
        let unknown = false;
        batch.forEach(({ key, intent }, index) => {
          const outcome = result.outcomes[index] ?? "unknown";
          if (outcome === "unknown") unknown = true;
          else if (outcome === "applied")
            learn({ ...intent.target, follow: intent.follow, at: intent.at });
          else {
            refused.set(key, { at: intent.at, blocked: outcome === "blocked" });
            changed = true;
          }
        });
        // A newer choice made elsewhere may have stood instead.
        result.follows.forEach(learn);
        if (result.failed || unknown)
          return retry(result.retryAfterMs, result.error);
      }
      // Only here: a read that works says nothing about a write that fails.
      failures = 0;
      if (entries === choices.entries) settle(true);
    } finally {
      sending = false;
      if (!closed) publish();
      deferred.refresh?.();
      // What came from another device meanwhile.
      check();
    }
  }

  /** The choices made here that no newer one has replaced. Sending a replaced
   * one too could alternate forever with the newer, if the relay refuses both. */
  const mine = () => {
    const synced = choices.entries();
    return new Map(
      [...choices.own()].filter(([key, { at }]) => synced.get(key)?.at === at),
    );
  };

  /** The synced choices changed. */
  function check() {
    // A read sends what it finds missing; a send ends here again.
    if (closed || !loaded || reading || sending || timer) return;
    if (due(mine()).length) void send(mine);
    else if (!settled) void send(choices.entries);
    else if (due(choices.entries()).length) void read();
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
        changed = true;
        settle(false);
        continue;
      }
      read.follows.forEach(learn);
      after = read.next;
      if (!read.more) break;
    }
    loaded = true;
    readAt = now();
    publish();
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
        void send(choices.entries);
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

  const stop = choices.subscribe(check);
  return {
    read,
    /** Reads, unless another read just did. */
    readIfStale: () =>
      now() - readAt < FOLLOWS_READ_FLOOR_MS ? check() : void read(),
    /** The channel list gained these. While it is still loading they are no
     * joins: the first read covers them. Earlier choices in one just joined
     * are behind the position already read, so this reads from the start. */
    gained(channelIds: ReadonlySet<string>, loading: boolean) {
      settle(false);
      if (loading) return check();
      for (const [key, { blocked }] of refused)
        if (blocked && channelIds.has(channelOf(key))) refused.delete(key);
      restart = true;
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
