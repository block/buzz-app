/**
 * The basic self-heal, once per installation after its carryover. After the
 * carryover closes, a read made only in NIP-RS (on a build that has not moved
 * to the relay yet, or while this one waited to) never reaches the relay, so
 * its row stays unread there. On the first start after this installation's
 * carryover settled, every row the relay lists unread or muted that this
 * installation's own NIP-RS reads show read through its newest message gets
 * one `mark_through` for that message (`preview.id`, as
 * `docs/buzz-v1-activity.md` says to mark a row read).
 *
 * Only this installation's own read positions count, never a peer's merged
 * in; a thread row counts only its own `thread:` read, never a channel-wide
 * one. A tie heals: NIP-RS keeps a read as the read message's `created_at`
 * and counts a message unread only when it is later. A row with a manual
 * unread still in force is left alone. `preview.created_at` is the stored
 * event's signed `created_at`, the clock NIP-RS reads use; `at` (arrival) is
 * never compared.
 */

import type { ActivityRow, ActivityTarget, ReadIntent } from "./activity-api";
import { carryBackoff, nipRsSettled } from "./activity-carryover";
import type { ActivityStore } from "./activity-store";
import {
  effectiveFrontier,
  overrideActive,
  ownValue,
  type ReadState,
} from "./read-state-model";
import { UNRESOLVED_ROOT, type LocalCover } from "./read-state-storage";
import type { UnreadCapability } from "./unread";

/** The longest the heal waits before its first write, so installations that
 * upgrade together spread their bursts, as reconnects do. */
export const HEAL_JITTER_MS = 10_000;

export type HealSource = Readonly<{
  /** The NIP-RS capability itself, never the relay overlay. */
  base: UnreadCapability;
  /** Read positions this installation advanced itself, keyed as NIP-RS
   * keys them (`<channel>`, `thread:<root>`); never a peer's. */
  own(): Readonly<Record<string, number>>;
  /** A manual unread is in force on this scope: see `localMarked`. */
  marked(target: ActivityTarget): boolean;
}>;

const activityTarget = (row: ActivityRow): ActivityTarget =>
  row.rootId
    ? { channelId: row.channelId, rootId: row.rootId }
    : { channelId: row.channelId };

/** NIP-RS's key for a scope: `<channel>` or `thread:<root>`. */
const scopeKey = (target: ActivityTarget) =>
  target.rootId ? `thread:${target.rootId}` : target.channelId;

/** This installation's own read of the row's scope, if it stored one. */
const ownRead = (own: Readonly<Record<string, number>>, row: ActivityRow) =>
  ownValue(own, scopeKey(activityTarget(row)));

/** The relay lists the row unread or muted, with a newest message. */
const healable = (
  row: ActivityRow,
): row is ActivityRow & {
  preview: NonNullable<ActivityRow["preview"]>;
} => (row.unread || row.muted) && !!row.preview;

/** One `mark_through` per row the relay lists unread or muted (a mute hides
 * unread, and marking it reads its mentions) whose newest message this
 * installation's own NIP-RS reads show read, and that has no manual unread
 * in force. */
export function healIntents(
  rows: Iterable<ActivityRow>,
  source: HealSource,
): ReadIntent[] {
  const own = source.own();
  return [...rows].flatMap((row): ReadIntent[] => {
    if (!healable(row)) return [];
    const read = ownRead(own, row);
    if (read === undefined || read < row.preview.createdAt) return [];
    if (source.marked(activityTarget(row))) return [];
    return [
      {
        type: "mark_through",
        target: activityTarget(row),
        messageId: row.preview.id,
      },
    ];
  });
}

/** The heal has not run, and can now: the carryover settled in an earlier
 * start, a read has answered this start, and NIP-RS has settled. */
const due = (source: HealSource, store: ActivityStore) =>
  store.carriedBefore &&
  !store.snapshot().healed &&
  store.readThisStart() &&
  nipRsSettled(source.base.sync());

/** One pass, once NIP-RS has loaded. Saves the heal as done when every
 * outcome is known; `retry` when one is not, and `skip` when the heal is no
 * longer due or the binding closed meanwhile. */
async function healPass(
  source: HealSource,
  store: ActivityStore,
  open: () => boolean,
): Promise<"skip" | "done" | "retry"> {
  await source.base.ensure().catch(() => {});
  if (!open() || !due(source, store)) return "skip";
  // A mark still in flight or owed a retry shows its row read: wait until
  // the relay has answered it rather than count it done.
  if (store.marksPending()) return "retry";
  const intents = healIntents(store.snapshot().rows.values(), source);
  const outcomes = await store.send(intents);
  if (!open() || !due(source, store)) return "skip";
  if (outcomes.includes("unknown")) return "retry";
  store.settleHeal();
  return "done";
}

/** Runs the heal once it can, after a random wait of up to
 * `HEAL_JITTER_MS`. Safe to call on every trigger: one run at a time, none
 * once healed, and a run with an unknown outcome waits out a backoff and
 * looks again (a mark that landed meanwhile leaves its row read). */
export function createHeal(
  source: HealSource,
  store: ActivityStore,
  random: () => number = Math.random,
) {
  let running: Promise<void> | undefined;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let jittered = false;
  let failures = 0;
  let closed = false;
  const later = (wait: number) => {
    waiting = setTimeout(() => {
      waiting = undefined;
      void heal.run();
    }, wait);
  };
  async function attempt() {
    if (!due(source, store)) return;
    if (!jittered) {
      jittered = true;
      return later(random() * HEAL_JITTER_MS);
    }
    const pass = await healPass(source, store, () => !closed);
    if (pass === "retry") later(carryBackoff(failures++, random));
  }
  const heal = {
    run() {
      if (closed || waiting) return Promise.resolve();
      running ??= attempt().finally(() => (running = undefined));
      return running;
    },
    dispose() {
      closed = true;
      clearTimeout(waiting);
    },
  };
  return heal;
}

/** What `localMarked` reads of this installation's NIP-RS state. */
export type LocalMarks = Readonly<{
  state(): ReadState;
  localUnread(key: string): number | undefined;
  localUnreadKeys(): readonly string[];
  localCover(key: string): LocalCover | undefined;
  home(id: string): string | undefined;
}>;

/** A manual unread is in force on `target`, read from the saved marks
 * themselves rather than an unread snapshot (which reports none for a
 * channel before the roster is confirmed, or a thread whose root is not
 * loaded): this installation's own mark on the scope, a synced unread no
 * later read has passed, or a message in the scope marked unread here. */
export function localMarked(marks: LocalMarks, target: ActivityTarget) {
  const key = scopeKey(target);
  const state = marks.state();
  return (
    !!marks.localUnread(key) ||
    overrideActive(
      ownValue(state.overrides, key),
      effectiveFrontier(state, key, target.channelId),
    ) ||
    messageMarked(marks, target)
  );
}

/** A message in `target` is marked unread on this installation ("mark
 * unread from here"). A message mark ends only when read here, so one that
 * is saved is in force. A mark whose channel is unknown is left out; one
 * whose thread is still being looked up counts for every thread of its
 * channel. */
function messageMarked(marks: LocalMarks, target: ActivityTarget) {
  return marks.localUnreadKeys().some((key) => {
    if (!key.startsWith("msg:")) return false;
    const cover = marks.localCover(key);
    if ((cover?.[2] ?? marks.home(key.slice(4))) !== target.channelId)
      return false;
    if (!target.rootId) return true;
    const root = cover?.[3];
    return (
      root === undefined || root === UNRESOLVED_ROOT || root === target.rootId
    );
  });
}
