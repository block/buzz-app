/**
 * The relay's `/buzz/v1` rows on top of the NIP-RS unread capability. Row
 * state (a sidebar row bold, a thread listed, an Activity row) comes from the
 * relay once its list has loaded; message display (the "new" divider, which
 * messages are unread) still comes from local evidence, since the relay's rows
 * carry no per-message read position. Every mark is saved locally as before
 * and also sent to the relay as an intent once the NIP-RS carryover has
 * settled (the store holds it until then), except Mark as unread on one
 * message, which stays on this device.
 *
 * Opening a channel is not reading it: entering a channel sends no intent,
 * and a channel's row shows the relay's `unread`, never the local `seen:` cut.
 */

import {
  ACTIVITY_ELIGIBLE_KINDS,
  previewChars,
  type ActivityRow,
  type ActivityTarget,
  type ReadIntent,
} from "./activity-api";
import {
  capturePreview,
  scopeKeyOf,
  type ActivityState,
  type ActivityStore,
  type CapturedRowPreview,
} from "./activity-store";
import { agentAudience } from "./audience";
import type { RelayEvent } from "./events";
import type { InboxItem, InboxSnapshot } from "./inbox";
import { compareMessages, eventMs } from "./message-order";
import type { ReadMutationResult } from "./read-state";
import type { ReadTarget } from "./read-state-model";
import { threadReference } from "./thread-reference";
import type {
  InboxMessageProjection,
  ReadingHandle,
  ThreadActivitySnapshot,
  UnreadCapability,
  UnreadSnapshot,
} from "./unread";

type EventLookup = (id: string) => RelayEvent | undefined;
type MessageProjectionLookup = (
  channelId: string,
  messageId: string,
) => InboxMessageProjection | undefined;

const tag = (event: RelayEvent, name: string) =>
  event.tags.find((entry) => entry[0] === name)?.[1];
const channelOf = (event: RelayEvent) => tag(event, "h");
const tagsViewer = (event: RelayEvent, viewer: string) =>
  event.tags.some(([name, value]) => name === "p" && value === viewer);
/** Also sent to the channel: an "Also send to channel" reply. */
const isBroadcast = (event: RelayEvent) =>
  event.tags.some(([name, value]) => name === "broadcast" && value === "1");
/** The relay's rule, so a live message changes a row only when the relay's
 * own list would. */
const isContent = (event: RelayEvent) =>
  ACTIVITY_ELIGIBLE_KINDS.includes(event.kind);

/** A live event as the store's rule reads it, or undefined when it is not a
 * channel message. */
export function liveMessage(event: RelayEvent, viewer: string) {
  const channelId = channelOf(event);
  if (!isContent(event) || !channelId) return;
  return {
    channelId,
    id: event.id,
    pubkey: event.pubkey,
    createdAt: event.created_at,
    text: previewChars(event.content),
    rootId: threadReference(event)?.rootId,
    broadcast: isBroadcast(event),
    agents: agentAudience(event),
    own: event.pubkey === viewer,
  };
}

/** The local target a relay row stands for. */
const rowTarget = (row: ActivityRow): ReadTarget =>
  row.kind === "thread"
    ? { kind: "thread", channelId: row.channelId, rootId: row.id }
    : { kind: "channel", channelId: row.channelId };

const activityTarget = (target: ReadTarget): ActivityTarget =>
  target.kind === "thread"
    ? { channelId: target.channelId, rootId: target.rootId }
    : { channelId: target.channelId };

/** One relay view of the rows, indexed per channel, rebuilt only when the
 * store's state changes. */
type RowIndex = Readonly<{
  conversation: ReadonlyMap<string, ActivityRow>;
  threads: ReadonlyMap<string, readonly ActivityRow[]>;
  thread: ReadonlyMap<string, ActivityRow>;
  /** Conversations whose row is muted. */
  muted: readonly string[];
  /** The rows Activity can show by their preview, unread first and then the
   * latest arrival. A channel's row is no conversation there. */
  listed: readonly ActivityRow[];
}>;
const rowIndexes = new WeakMap<ReadonlyMap<string, ActivityRow>, RowIndex>();
/** The index of `rows`, built once per rows map for every reader. */
export function indexRows(rows: ReadonlyMap<string, ActivityRow>): RowIndex {
  const cached = rowIndexes.get(rows);
  if (cached) return cached;
  const conversation = new Map<string, ActivityRow>();
  const threads = new Map<string, ActivityRow[]>();
  const thread = new Map<string, ActivityRow>();
  const muted: string[] = [];
  for (const row of rows.values()) {
    if (row.kind !== "thread") {
      conversation.set(row.channelId, row);
      if (row.muted) muted.push(row.channelId);
      continue;
    }
    thread.set(row.id, row);
    const list = threads.get(row.channelId) ?? [];
    list.push(row);
    threads.set(row.channelId, list);
  }
  const listed = [...rows.values()]
    .filter((row) => row.kind !== "channel" && row.preview?.text !== undefined)
    .sort((a, b) => Number(b.unread) - Number(a.unread) || b.at - a.at);
  const index = { conversation, threads, thread, muted, listed };
  rowIndexes.set(rows, index);
  return index;
}

/** A channel's unread from its relay row, in its top-level fields and its
 * sidebar row alike, so every caller (the row, Mark as read or unread,
 * Escape, archived DMs) agrees. Message counts stay local; the relay decides
 * whether the channel is unread. A muted row keeps local attention, since a
 * mention gets through a mute. */
function channelSnapshot(
  base: UnreadSnapshot,
  row: ActivityRow,
): UnreadSnapshot {
  const counted = relayCounts(base, row);
  // A message marked unread on this device stays unread here, whatever the
  // relay row says: the mark is device-only and sent nowhere.
  const marks = base.marked ?? { count: 0, attention: 0 };
  const observed = Math.max(counted.observed, marks.count);
  const attention = Math.max(counted.attention, marks.attention);
  // The relay never lists a muted row as unread, so a mark on it is local
  // alone: keep it, or Mark as unread would do nothing.
  const kept = row.muted;
  return Object.freeze({
    ...base,
    observedCount: observed,
    attentionCount: attention,
    manual: kept ? base.manual : "none",
    row: Object.freeze({
      observedCount: observed,
      attentionCount: attention,
      threadCount: base.row?.threadCount ?? 0,
      markedCount: base.row?.markedCount ?? 0,
    }),
  });
}

/** A thread's row state from its relay row: `row` carries the relay's unread
 * decision for sidebar rows, badges and menus, while top-level `observedCount`
 * drops on a relay read without inventing local counts on a relay unread so
 * `ThreadPanel` never pages endlessly for replies absent from local evidence.
 * Device-local reply marks (`base.marked`) survive a relay read. */
function threadSnapshot(
  base: UnreadSnapshot,
  row: ActivityRow,
): UnreadSnapshot {
  const counted = relayCounts(base, row);
  const marks = base.marked ?? { count: 0, attention: 0 };
  const observed = Math.max(counted.observed, marks.count);
  const attention = Math.max(counted.attention, marks.attention);
  const markedCount = Math.max(0, marks.count - marks.attention);
  const projectedRow = Object.freeze({
    observedCount: observed,
    attentionCount: attention,
    threadCount: 0,
    markedCount,
  });
  if (readOnRelay(row)) {
    return Object.freeze({
      ...base,
      observedCount: observed,
      attentionCount: attention,
      manual: "none",
      row: projectedRow,
    });
  }
  return Object.freeze({
    ...base,
    row: projectedRow,
  });
}

/** A single message whose enclosing relay row is read drops its local counts
 * unless this device explicitly marked that message unread. Never promotes an
 * unread message from a channel row, since the relay tracks rows rather than
 * individual messages. */
function messageSnapshot(base: UnreadSnapshot): UnreadSnapshot {
  if (base.manual === "local-only") return base;
  if (base.coverage === "unknown" && base.manual === "none") return base;
  const marks = base.marked ?? { count: 0, attention: 0 };
  const observed = marks.count;
  const attention = marks.attention;
  if (
    base.observedCount === observed &&
    base.attentionCount === attention &&
    base.manual === "none"
  ) {
    return base;
  }
  return Object.freeze({
    ...base,
    observedCount: observed,
    attentionCount: attention,
    manual: "none",
  });
}

/** The counts a relay row leaves a channel: local attention only while the
 * row is unread or muted, and at least one unread message whenever it counts. */
function relayCounts(base: UnreadSnapshot, row: ActivityRow) {
  const attention = row.unread || row.muted ? (base.attentionCount ?? 0) : 0;
  const counts = row.unread || attention > 0;
  const observed = counts ? Math.max(1, base.observedCount ?? 0, attention) : 0;
  return { observed, attention };
}

/** Whether the relay says this target was read: its row is listed, not
 * unread and not muted (a muted row's mentions still count locally). */
const readOnRelay = (row: ActivityRow | undefined) =>
  !!row && !row.unread && !row.muted;

/** Whether an Inbox item is read on the relay. A non-broadcast reply in a DM
 * thread leaves the DM conversation row read while flagging its thread row
 * unread, so DM items must also check their matching (or listed) thread rows. */
function itemReadOnRelay(
  item: InboxItem,
  index: RowIndex,
  target: ReadTarget,
): boolean {
  if (target.kind === "thread")
    return readOnRelay(index.thread.get(target.rootId));
  const conversation = index.conversation.get(item.channelId);
  if (!readOnRelay(conversation)) return false;
  if (conversation?.kind !== "dm") return true;
  if (item.rootId) {
    const thread = index.thread.get(item.rootId);
    if (thread && !readOnRelay(thread)) return false;
  }
  const threads = index.threads.get(item.channelId);
  if (threads?.some((thread) => thread.unread)) return false;
  return true;
}

const locallyUnread = (item: InboxItem) =>
  item.unreadCount > 0 || item.manual || !!item.moreUnread;

/** A DM item shown unread once the relay lists its row (or a DM thread row) as
 * unread, as when another device flagged it: local evidence alone has it read.
 * Only a DM item targets its channel. So is a thread whose root is missing:
 * only the relay can mark it unread. Its mention keeps its own read state. */
function relayUnread(item: InboxItem, index: RowIndex): InboxItem {
  if (locallyUnread(item)) return item;
  if (item.target.kind === "thread")
    return item.rootUnknown && index.thread.get(item.target.rootId)?.unread
      ? Object.freeze({ ...item, unreadCount: 1 })
      : item;
  if (item.target.kind !== "channel") return item;
  const conversation = index.conversation.get(item.channelId);
  const unread =
    conversation?.unread ||
    (conversation?.kind === "dm" &&
      ((item.rootId ? index.thread.get(item.rootId)?.unread : false) ||
        index.threads.get(item.channelId)?.some((thread) => thread.unread)));
  return unread ? Object.freeze({ ...item, unreadCount: 1 }) : item;
}

/** An item, and its mention projection, shown read once the relay lists its
 * row as read. It stays in the Inbox, as the NIP-RS path keeps recent read
 * conversations: Activity's own filter decides whether a read one shows. */
function relayRead(
  item: InboxItem,
  index: RowIndex,
  isMarked: (channelId: string, messageId: string) => boolean,
  projection?: MessageProjectionLookup,
  target = item.target,
): InboxItem {
  const mention =
    item.mention &&
    relayRead(
      item.mention,
      index,
      isMarked,
      projection,
      // With the root missing, a mention targets its message, not the thread.
      item.rootUnknown ? target : item.mention.target,
    );
  if (!itemReadOnRelay(item, index, target) || !locallyUnread(item))
    return mention === item.mention
      ? item
      : Object.freeze({ ...item, mention });
  const { moreUnread: _, ...rest } = item;
  // Messages marked unread on this device stay unread: the mark is device-only.
  const marked = item.messages.filter(({ id }) => isMarked(item.channelId, id));
  if (marked.length) {
    const representative = marked[0] as (typeof marked)[number];
    const shown = marked[marked.length - 1] as (typeof marked)[number];
    const rep = projection?.(item.channelId, representative.id);
    if (!rep)
      return Object.freeze({
        ...rest,
        messageId: representative.id,
        unreadCount: marked.length,
        manual: true,
        mention,
      });
    const {
      rootId: _rootId,
      rootUnknown: _rootUnknown,
      threadOnly: _threadOnly,
      previewCut,
      ...baseRest
    } = rest;
    const repRoot =
      item.target.kind === "thread" && !item.rootUnknown
        ? item.target.rootId
        : rep.rootId;
    const dm = item.target.kind === "channel";
    const threadOnly =
      dm &&
      !!repRoot &&
      marked.every(
        ({ id }) => projection?.(item.channelId, id)?.rootId === repRoot,
      );
    const shownProjection =
      shown.id === item.previewMessageId
        ? undefined
        : projection?.(item.channelId, shown.id);
    return Object.freeze({
      ...baseRest,
      ...(shownProjection
        ? {
            authorId: shownProjection.authorId,
            workflowOwnerId: shownProjection.workflowOwnerId,
            preview: shownProjection.preview,
            previewMessageId: shownProjection.previewMessageId,
            previewMentions: shownProjection.previewMentions,
            createdAt: shownProjection.createdAt,
          }
        : previewCut
          ? { previewCut }
          : {}),
      messageId: representative.id,
      ...(repRoot
        ? { rootId: repRoot }
        : rep.reply
          ? { rootUnknown: true as const }
          : {}),
      ...(threadOnly ? { threadOnly: true as const } : {}),
      unreadCount: marked.length,
      manual: true,
      mention,
    });
  }
  return Object.freeze({ ...rest, unreadCount: 0, manual: false, mention });
}

/** Memoises `derive(input)` by the identity of every input, so a consumer
 * of `useSyncExternalStore` gets the same snapshot until something changed. */
function memo<K, I extends readonly unknown[], O>(derive: (...input: I) => O) {
  const cache = new Map<K, { input: I; output: O }>();
  return (key: K, ...input: I): O => {
    const hit = cache.get(key);
    if (hit?.input.every((value, index) => value === input[index]))
      return hit.output;
    const output = derive(...input);
    cache.set(key, { input, output });
    return output;
  };
}

export type ActivityUnreadOptions = Readonly<{
  base: UnreadCapability;
  store: ActivityStore;
  viewer: string;
  event: EventLookup;
  /** Folded Inbox preview and verified root lookup from `createUnread`, so
   * device-marked previews reuse the exact same projection as `inbox()`. */
  projection?: MessageProjectionLookup;
  /** `"relay"` (default) shows relay row state in the UI; `"local"` keeps
   * NIP-RS row state while still forwarding marks to the relay store. */
  display?: "local" | "relay";
  /** Changes when the relay connection does, so a repeated read is sent
   * again once rows may be stale. */
  connection?: () => unknown;
}>;

/** The store's rows, indexed per channel once per change. */
class RelayRows {
  private indexed: { rows: ActivityState["rows"]; index: RowIndex } | undefined;
  constructor(private readonly store: ActivityStore) {}

  index() {
    const { rows } = this.store.snapshot();
    if (this.indexed?.rows !== rows)
      this.indexed = { rows, index: indexRows(rows) };
    return this.indexed.index;
  }

  /** The list has loaded at least once; a stale one still answers. */
  hasList() {
    const { status } = this.store.snapshot();
    return status === "ready" || status === "stale";
  }

  /** Safe to display relay row state in the UI (`on` mode): the list has
   * loaded AND one-time NIP-RS carryover has finished, so pre-migration
   * unreads never flash as read before `carry_unread` lands. */
  loaded() {
    return this.carried() && this.hasList();
  }

  carried() {
    return this.store.isCarried;
  }

  /** Whether the relay lists `target` read, in a list read or write echo
   * within `ROW_TRUSTED_MS` and after carryover. A muted row never does: it
   * is never unread, so Mark as unread on another device would not show. */
  listsRead(target: ReadTarget) {
    const row = this.row(target);
    return (
      this.loaded() &&
      !!row &&
      !row.unread &&
      !row.muted &&
      this.store.rowWithin(row, ROW_TRUSTED_MS)
    );
  }

  row(target: ReadTarget) {
    const rows = this.index();
    return target.kind === "thread"
      ? rows.thread.get(target.rootId)
      : rows.conversation.get(target.channelId);
  }

  all() {
    return [...this.store.snapshot().rows.values()];
  }
}

/** How long a list read or write echo is trusted to say a row is still read,
 * so a repeated mark can be skipped. Another device's Mark as unread reaches
 * this one only with the next read, so a reread after this long always
 * writes. Focus reads the list again after the same span. */
const ROW_TRUSTED_MS = 10_000;
/** Rows, and messages per row, whose sent marks are remembered. */
const SENT_ROWS = 256;
const SENT_IDS = 128;

/** Maximum `mark_through` anchors sent for one `markTimelineRead` batch:
 * covers ±15 min author clock skew (`1_800` s) without turning a 152-message
 * Solo Inbox item into 152 relay transactions. */
const MAX_TIMELINE_ANCHORS = 4;
const TIMELINE_SKEW_SECS = 1_800;

/** Which intents each local mark becomes. */
class ActivityIntents {
  constructor(
    private readonly rows: RelayRows,
    private readonly base: UnreadCapability,
    private readonly event: EventLookup,
  ) {}

  /** Anchors for a timeline batch mark: the relay row's preview when `ids`
   * holds it (so the true latest arrival is never dropped behind fast-clock
   * messages), then the newest message and up to `MAX_TIMELINE_ANCHORS`
   * newest ones within the author clock skew window. */
  timeline(channelId: string, ids: readonly string[]): ReadIntent[] {
    const known = [...new Set(ids)]
      .flatMap((id) => {
        const found = this.event(id);
        return found ? [{ id, createdAt: found.created_at }] : [];
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    const newest = known[0];
    if (!newest) return [];
    const previewId = this.rows.row({ kind: "channel", channelId })?.preview
      ?.id;
    const preview = known.find(({ id }) => id === previewId);
    const recent = known.filter(
      (entry) => newest.createdAt - entry.createdAt <= TIMELINE_SKEW_SECS,
    );
    return (
      preview ? [preview, ...recent.filter((e) => e !== preview)] : recent
    )
      .slice(0, MAX_TIMELINE_ANCHORS)
      .map(({ id }) => ({
        type: "mark_through",
        target: { channelId },
        messageId: id,
      }));
  }

  /** A row read through what it shows: the relay's preview, otherwise the
   * newest message local evidence holds. */
  throughRow(target: ReadTarget): ReadIntent[] {
    const messageId =
      this.rows.row(target)?.preview?.id ??
      this.base.snapshot(target).latestMessage?.id;
    return messageId
      ? [{ type: "mark_through", target: activityTarget(target), messageId }]
      : [];
  }

  /** Whether a read sweeps this row: unread on the relay, or, before
   * carryover lands, unread in NIP-RS (the pending `carry_unread` may make it
   * unread, and the mark queues after it). */
  private sweeps(row: ActivityRow) {
    if (row.unread) return true;
    if (this.rows.carried()) return false;
    const local = this.base.snapshot(rowTarget(row));
    return local.manual !== "none" || (local.observedCount ?? 0) > 0;
  }

  /** A whole channel: its timeline and each of its threads a read sweeps, as
   * the local channel read covers its replies. */
  channel(channelId: string): ReadIntent[] {
    const threads = this.rows.index().threads.get(channelId) ?? [];
    return [
      ...this.throughRow({ kind: "channel", channelId }),
      ...threads
        .filter((row) => this.sweeps(row))
        .flatMap((row) => this.throughRow(rowTarget(row))),
    ];
  }

  /** Every unread row Mark all as read clears, read through its preview:
   * those in `channelIds` when given, otherwise the whole community. With
   * `beforeSec` (a cold load after the click), only rows that arrived before
   * the click's second: one from that second may be newer than anything shown,
   * so it stays unread. */
  all(channelIds?: ReadonlySet<string>, beforeSec?: number): ReadIntent[] {
    return this.rows
      .all()
      .filter((row) => !channelIds || channelIds.has(row.channelId))
      .filter((row) => this.sweeps(row))
      .filter((row) => beforeSec === undefined || row.at < beforeSec)
      .flatMap((row) => this.throughRow(rowTarget(row)));
  }

  /** A message's scope: its thread when it is a reply. */
  scope(id: string): ActivityTarget | undefined {
    const found = this.event(id);
    const channelId = found && channelOf(found);
    if (!found || !channelId) return;
    const rootId = threadReference(found)?.rootId;
    return rootId ? { channelId, rootId } : { channelId };
  }

  /** Messages read on their own, each in its scope. */
  messages(
    ids: readonly string[],
  ): Extract<ReadIntent, { type: "mark_read" }>[] {
    return ids.flatMap((messageId) => {
      const target = this.scope(messageId);
      return target ? [{ type: "mark_read" as const, target, messageId }] : [];
    });
  }

  /** The messages a bottom catch-up reads through: `messageId`, the newest
   * shown message the relay counts in `target`, and the relay row's preview
   * when the reader was shown it. The relay orders by arrival, not by the
   * timeline's order, and counts an "Also send to channel" reply in the
   * channel, so the timeline's bottom may not be the relay's newest message,
   * and a row listed before a replayed message still previews an older one.
   * A message the reader was not shown is never read through. */
  catchUpAnchors(
    target: ReadTarget,
    messageId: string,
    shown: ReadonlySet<string>,
  ): string[] {
    const previewId = this.rows.row(target)?.preview?.id;
    const counted = [...shown].flatMap((id) => {
      const found = this.event(id);
      return found && this.counts(target, found) ? [order(found)] : [];
    });
    const newest = counted.sort(compareMessages).at(-1)?.id;
    const preview = counted.find(({ id }) => id === previewId)?.id;
    return [
      ...new Set([
        messageId,
        ...(newest ? [newest] : []),
        ...(preview ? [preview] : []),
      ]),
    ];
  }

  /** Whether the relay counts `event` in `target`'s row: a thread's replies,
   * or a channel's top-level messages and "Also send to channel" replies to
   * a top-level message. */
  private counts(target: ReadTarget, event: RelayEvent) {
    if (
      target.kind === "message" ||
      !isContent(event) ||
      channelOf(event) !== target.channelId
    )
      return false;
    const ref = threadReference(event);
    if (target.kind === "thread") return ref?.rootId === target.rootId;
    return !ref || (ref.parentId === ref.rootId && isBroadcast(event));
  }

  through(target: ReadTarget, messageId: string): ReadIntent[] {
    return target.kind === "message"
      ? this.messages([target.messageId])
      : [{ type: "mark_through", target: activityTarget(target), messageId }];
  }
}

type Send = (
  intents: readonly ReadIntent[],
  captured?: ReadonlyMap<ReadIntent, CapturedRowPreview>,
) => void;

/** Row state from the relay once it has loaded, `base` before then and for
 * any target the relay does not list. Snapshots keep their identity until
 * something they read changes. */
function rowViews(
  base: UnreadCapability,
  rows: RelayRows,
  store: ActivityStore,
  event: EventLookup,
  projection?: MessageProjectionLookup,
) {
  const isMarked = (channelId: string, messageId: string) =>
    !!base.attention(channelId, messageId).marked;
  const channelView = memo((snapshot: UnreadSnapshot, row: ActivityRow) =>
    channelSnapshot(snapshot, row),
  );
  const threadView = memo((snapshot: UnreadSnapshot, row: ActivityRow) =>
    threadSnapshot(snapshot, row),
  );
  const messageView = memo((snapshot: UnreadSnapshot) =>
    messageSnapshot(snapshot),
  );
  const inboxView = memo((inbox: InboxSnapshot, index: RowIndex) =>
    Object.freeze({
      ...inbox,
      items: inbox.items.map((item) =>
        relayUnread(relayRead(item, index, isMarked, projection), index),
      ),
    }),
  );
  const activityView = memo(
    (activity: ThreadActivitySnapshot, index: RowIndex) => {
      return Object.freeze({
        ...activity,
        items:
          activity.items?.filter(
            (item) =>
              !readOnRelay(index.thread.get(item.rootId)) || !!item.marked,
          ) ?? activity.items,
      });
    },
  );
  // Each subscription owns its store listener: callers pass one callback
  // for many targets, and the store's set would hold it once for all.
  const both = (stop: () => void, listener: () => void) => {
    const stopStore = store.subscribe(() => listener());
    return () => {
      stop();
      stopStore();
    };
  };
  return {
    snapshot(target: ReadTarget) {
      const snapshot = base.snapshot(target);
      if (!rows.loaded()) return snapshot;
      if (target.kind === "channel") {
        const row = rows.row(target);
        return row ? channelView(target.channelId, snapshot, row) : snapshot;
      }
      if (target.kind === "thread") {
        const row = rows.row(target);
        return row
          ? threadView(`${target.channelId}/${target.rootId}`, snapshot, row)
          : snapshot;
      }
      const found = event(target.messageId);
      const replyRoot = found && threadReference(found)?.rootId;
      const index = rows.index();
      const read = replyRoot
        ? readOnRelay(index.thread.get(replyRoot))
        : readOnRelay(index.conversation.get(target.channelId)) ||
          readOnRelay(index.thread.get(target.messageId));
      return read
        ? messageView(`${target.channelId}/${target.messageId}`, snapshot)
        : snapshot;
    },
    subscribe: (target: ReadTarget, listener: () => void) =>
      both(base.subscribe(target, listener), listener),
    inbox() {
      const inbox = base.inbox();
      return rows.loaded() ? inboxView("inbox", inbox, rows.index()) : inbox;
    },
    subscribeInbox: (listener: () => void) =>
      both(base.subscribeInbox(listener), listener),
    activity(channelId: string) {
      const activity = base.activity(channelId);
      if (!rows.loaded()) return activity;
      return activityView(channelId, activity, rows.index());
    },
    subscribeActivity: (channelId: string, listener: () => void) =>
      both(base.subscribeActivity(channelId, listener), listener),
  };
}

/** The row `target` belongs to. */
const readTarget = (target: ActivityTarget): ReadTarget =>
  target.rootId
    ? { kind: "thread", channelId: target.channelId, rootId: target.rootId }
    : { kind: "channel", channelId: target.channelId };

/** A message's place in the timeline's order. */
const order = (event: RelayEvent) => ({
  id: event.id,
  createdAt: event.created_at,
  createdAtMs: eventMs(event),
});

/** Dwell reads a mention, or a reply that tags you; bottom dwell reads its
 * scope through the message. */
function relayReading(
  store: ActivityStore,
  base: UnreadCapability,
  rows: RelayRows,
  intents: ActivityIntents,
  send: Send,
  tagsYou: (id: string) => boolean,
  connection: () => unknown,
) {
  type Mark = Extract<ReadIntent, { type: "mark_read" | "mark_through" }>;
  // Retain the exact intent so a partial response only covers the mark it applied.
  type History = { connection: unknown; marks: Map<string, Mark> };
  const sent = new Map<string, History>();
  const unsent = (
    type: Mark["type"],
    target: ActivityTarget,
    ids: readonly string[],
    shown?: ReadonlySet<string>,
  ) => {
    const key = `${type}:${scopeKeyOf(target)}`;
    const now = connection();
    const prior = sent.get(key);
    const marks =
      prior && prior.connection === now ? prior.marks : new Map<string, Mark>();
    const scope = readTarget(target);
    const read = rows.listsRead(scope);
    const row = shown && rows.row(scope);
    const preview = row?.preview?.id;
    const fresh: Mark[] = [];
    for (const [index, messageId] of ids.entries()) {
      const previous = marks.get(messageId);
      if (previous && read) continue;
      // The first anchor is the original cutoff. A delayed unseen preview
      // can keep the row unread even after an extra anchor was applied.
      if (
        previous &&
        shown &&
        index > 0 &&
        (!row?.unread ||
          (preview && !shown.has(preview) && store.wasApplied(previous)))
      )
        continue;
      fresh.push({ type, target, messageId });
    }
    if (!fresh.length) return fresh;
    for (const mark of fresh) {
      marks.set(mark.messageId, mark);
      if (marks.size > SENT_IDS)
        marks.delete(marks.keys().next().value as string);
    }
    sent.delete(key);
    sent.set(key, { connection: now, marks });
    if (sent.size > SENT_ROWS) sent.delete(sent.keys().next().value as string);
    return fresh;
  };
  return (
    channelId: string,
    rootId?: string,
    visit?: object,
  ): ReadingHandle => {
    const handle = base.reading(channelId, rootId, visit);
    // Every message this lease was shown.
    const shown = new Set<string>();
    return Object.freeze({
      view(ids, viewing) {
        for (const id of ids) shown.add(id);
        handle.view(ids, viewing);
      },
      dispose: handle.dispose,
      // Only what the lease read goes to the relay: a dwell a newer Mark as
      // unread invalidated must not clear it on every device.
      async observe(messageIds: readonly string[]) {
        const read = (await handle.observe(messageIds)) ?? [];
        // One check per row, so a batch keeps every message it sends.
        const scopes = new Map<
          string,
          { target: ActivityTarget; ids: string[] }
        >();
        for (const { target, messageId } of intents.messages(
          read.filter(tagsYou),
        )) {
          const scope = scopes.get(scopeKeyOf(target)) ?? { target, ids: [] };
          scope.ids.push(messageId);
          scopes.set(scopeKeyOf(target), scope);
        }
        send(
          [...scopes.values()].flatMap(({ target, ids }) =>
            unsent("mark_read", target, ids),
          ),
        );
        return read;
      },
      async catchUp(messageId: string, replyRoot?: string) {
        const read = (await handle.catchUp(messageId, replyRoot)) ?? false;
        if (!read) return false;
        const root = replyRoot ?? rootId;
        const target: ReadTarget = root
          ? { kind: "thread", channelId, rootId: root }
          : { kind: "channel", channelId };
        send(
          unsent(
            "mark_through",
            activityTarget(target),
            intents.catchUpAnchors(target, messageId, shown),
            shown,
          ),
        );
        return true;
      },
    });
  };
}

/** Counts Mark as unread per scope, so a read prepared before one can tell. */
class UnreadMarks {
  private readonly counts = new Map<string, number>();
  add(target: ActivityTarget) {
    const key = scopeKeyOf(target);
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
  }
  of(target: ActivityTarget) {
    return this.counts.get(scopeKeyOf(target)) ?? 0;
  }
}

/** Sends marks together, and fails unless the relay applied the `needed`
 * ones, which no local read state shows. Run again, it sends none that was
 * applied or is still waiting. */
function relaySave(
  store: ActivityStore,
  sent: readonly ReadIntent[],
  captured: ReadonlyMap<ReadIntent, CapturedRowPreview>,
  needed: readonly ReadIntent[],
) {
  let marks = sent;
  return async () => {
    const fresh: ReadIntent[] = [];
    marks = marks.map((mark) => {
      if (store.wasApplied(mark)) return mark;
      const waiting = store.waiting(mark);
      if (!waiting) fresh.push(mark);
      return waiting ?? mark;
    });
    await store.send(fresh, captured);
    await store.whenFlushed();
    if (
      !sent.every(
        (mark, at) =>
          !needed.includes(mark) || store.wasApplied(marks[at] as ReadIntent),
      )
    )
      throw new Error("The relay hasn't saved this yet. Try again.");
  };
}

/** Saves a mark on the relay alone, for a row it lists whose messages this
 * device does not hold: they have no local read state. Throws when prepared,
 * and refuses when run, if the viewer may no longer read the channel; also
 * refuses after a newer Mark as unread. Nothing is saved here, so it is done
 * only once the relay applied it. */
function relayOnlyMark(
  base: UnreadCapability,
  rows: RelayRows,
  store: ActivityStore,
  marked: UnreadMarks,
  channelId: string,
  sent: readonly ReadIntent[],
  needed = sent,
) {
  base.prepareChannelRead?.(channelId);
  const save = relaySave(store, sent, captureRowPreviews(rows, sent), needed);
  const before = sent.map(({ target }) => marked.of(target));
  return async (): Promise<ReadMutationResult> => {
    base.prepareChannelRead?.(channelId);
    if (sent.some(({ target }, at) => marked.of(target) !== before[at]))
      throw new Error("Marked unread since this read was prepared");
    await save();
    return {
      operationId: `relay-only:${channelId}:${Date.now()}`,
      durability: "saved",
      sync: "pending",
    };
  };
}

/** Prefix and single-message reads: saved locally first, then sent. */
function readMarks(
  base: UnreadCapability,
  rows: RelayRows,
  store: ActivityStore,
  event: EventLookup,
  display: "local" | "relay",
  intents: ActivityIntents,
  send: Send,
  marked: UnreadMarks,
) {
  const captured = base.markCapturedMessagesRead?.bind(base);
  const listed = (target: ReadTarget) =>
    display === "relay" && rows.loaded() ? rows.row(target) : undefined;
  type Steps = Parameters<UnreadCapability["prepareReadThrough"]>[0];
  const prepareReadThrough = (steps: Steps) =>
    steps.map((step) => {
      // A thread's own step reads its messages on the relay too.
      const sent = intents
        .through(step.target, step.messageId)
        .filter(
          ({ type, target: { rootId } }) =>
            type !== "mark_read" ||
            !steps.some(
              ({ target }) =>
                target.kind === "thread" && target.rootId === rootId,
            ),
        );
      let run: (() => Promise<ReadMutationResult>) | undefined;
      try {
        [run] = base.prepareReadThrough([step]);
      } catch (error) {
        const { target, messageId } = step;
        const { channelId } = target;
        // A held reply can't be read here while its thread's root is missing.
        const held = event(messageId);
        if (
          target.kind !== "thread" ||
          (held && threadReference(held)?.rootId !== target.rootId) ||
          listed(target)?.channelId !== channelId
        )
          throw error;
        return relayOnlyMark(base, rows, store, marked, channelId, sent);
      }
      return async () => {
        const result = await (run as NonNullable<typeof run>)();
        send(sent);
        return result;
      };
    });
  return {
    async markThrough(target: ReadTarget, messageId: string) {
      const result = await base.markThrough(target, messageId);
      send(intents.through(target, messageId));
      return result;
    },
    async markReadThrough(
      steps: Parameters<UnreadCapability["markReadThrough"]>[0],
    ) {
      const results: ReadMutationResult[] = [];
      for (const save of prepareReadThrough(steps)) results.push(await save());
      return results;
    },
    prepareReadThrough,
    async markTimelineRead(channelId: string, messageIds: readonly string[]) {
      const preview = listed({ kind: "channel", channelId })?.preview?.id;
      const unheld = messageIds.find((id) => id === preview && !event(id));
      const held = unheld
        ? messageIds.filter((id) => id !== unheld)
        : messageIds;
      const relayOnly =
        unheld &&
        relayOnlyMark(base, rows, store, marked, channelId, [
          { type: "mark_through", target: { channelId }, messageId: unheld },
        ]);
      if (relayOnly && !held.length) return relayOnly();
      const result = await base.markTimelineRead(channelId, held);
      send(intents.timeline(channelId, held));
      if (relayOnly) await relayOnly();
      return result;
    },
    async markMessageRead(channelId: string, messageId: string) {
      const result = await base.markMessageRead(channelId, messageId);
      send(intents.messages([messageId]));
      return result;
    },
    ...(captured && {
      async markCapturedMessagesRead(messageIds: readonly string[]) {
        const result = await captured(messageIds);
        send(intents.messages(messageIds));
        return result;
      },
    }),
  };
}

function captureRowPreviews(
  rows: RelayRows,
  intents: readonly ReadIntent[],
): ReadonlyMap<ReadIntent, CapturedRowPreview> {
  return new Map(
    intents.map((intent) => [
      intent,
      capturePreview(
        rows.row(
          intent.target.rootId
            ? {
                kind: "thread",
                channelId: intent.target.channelId,
                rootId: intent.target.rootId,
              }
            : { kind: "channel", channelId: intent.target.channelId },
        ),
      ),
    ]),
  );
}

/** Whole-row reads and unread marks. A channel's intents and row previews are
 * captured when the call is made, and any scope touched by a newer manual mark
 * while `markAllChannelsRead` is in flight is skipped so the sweep never
 * overwrites a later `mark_unread`. */
function rowMarks(
  base: UnreadCapability,
  rows: RelayRows,
  store: ActivityStore,
  event: EventLookup,
  display: "local" | "relay",
  intents: ActivityIntents,
  send: Send,
  marked: UnreadMarks,
) {
  const versions = new Map<string, number>();
  const touchScope = (target: ActivityTarget) => {
    const key = scopeKeyOf(target);
    versions.set(key, (versions.get(key) ?? 0) + 1);
  };
  const plan = (all: readonly ReadIntent[]) => ({
    all,
    captured: captureRowPreviews(rows, all),
  });
  const after = (
    run: () => Promise<ReadMutationResult>,
    sent: readonly ReadIntent[],
  ) => {
    const captured = captureRowPreviews(rows, sent);
    return async () => {
      for (const intent of sent) touchScope(intent.target);
      const result = await run();
      send(sent, captured);
      return result;
    };
  };
  /** `after`, but when it marks messages not held here, which the local save
   * says nothing about, the relay must apply those first. A refusal then
   * leaves nothing saved here, so the same read can be retried. Marks still
   * waiting are sent again without a retry, so that read is saved here too. */
  const afterRelay = (
    channelId: string,
    run: () => Promise<ReadMutationResult>,
    sent: readonly ReadIntent[],
  ) => {
    const unheld =
      display === "relay" && rows.loaded()
        ? sent.filter((mark) => "messageId" in mark && !event(mark.messageId))
        : [];
    if (!unheld.length) return after(run, sent);
    const save = relayOnlyMark(
      base,
      rows,
      store,
      marked,
      channelId,
      sent,
      unheld,
    );
    return async () => {
      for (const { target } of sent) touchScope(target);
      try {
        await save();
      } catch (error) {
        if (
          unheld.every((mark) => store.wasApplied(mark) || store.waiting(mark))
        )
          await run();
        throw error;
      }
      return run();
    };
  };
  const relayOnlyThread = (channelId: string, rootId: string) => {
    if (display !== "relay" || !rows.loaded() || event(rootId)) return;
    const row = rows.row({ kind: "thread", channelId, rootId });
    if (!row || row.channelId !== channelId) return;
    return row;
  };
  /** Activity's item for a Solo chat targets the message it shows. */
  const relayOnlySolo = (channelId: string, messageId: string) => {
    if (display !== "relay" || !rows.loaded() || event(messageId)) return false;
    const row = rows.row({ kind: "channel", channelId });
    return row?.kind === "solo" && row.preview?.id === messageId;
  };
  return {
    markChannelRead: (channelId: string) =>
      after(
        () => base.markChannelRead(channelId),
        intents.channel(channelId),
      )(),
    prepareChannelRead: (channelId: string, rootId?: string) =>
      afterRelay(
        channelId,
        base.prepareChannelRead(channelId, rootId),
        rootId
          ? intents.throughRow({ kind: "thread", channelId, rootId })
          : intents.channel(channelId),
      ),
    prepareThreadRead: (channelId: string, rootId: string) => {
      const target: ReadTarget = { kind: "thread", channelId, rootId };
      const sent = intents.throughRow(target);
      try {
        return after(base.prepareThreadRead(channelId, rootId), sent);
      } catch (error) {
        if (!relayOnlyThread(channelId, rootId) || sent.length === 0)
          throw error;
        const save = relayOnlyMark(base, rows, store, marked, channelId, sent);
        return () => {
          for (const intent of sent) touchScope(intent.target);
          return save();
        };
      }
    },
    async markAllChannelsRead(channelIds?: ReadonlySet<string>) {
      // The sweep is what the list holds at the click. On a cold list the local
      // sweep returns at once, so a confirmation never waits on the network,
      // and the relay marks go out detached after a fresh read (a hydrated
      // list may be old), leaving rows that arrived after the click unread.
      const clicked = new Map(versions);
      const clickedAtSec = Math.floor(Date.now() / 1000);
      // A list only hydrated from cache may be old: treat it as cold.
      const warm =
        rows.hasList() && store.isRefreshed
          ? plan(intents.all(channelIds))
          : undefined;
      const sendUntouched = ({ all, captured }: ReturnType<typeof plan>) =>
        send(
          all.filter(
            ({ target }) =>
              (versions.get(scopeKeyOf(target)) ?? 0) ===
              (clicked.get(scopeKeyOf(target)) ?? 0),
          ),
          captured,
        );
      const result = await base.markAllChannelsRead(channelIds);
      if (warm) sendUntouched(warm);
      else
        void (async () => {
          await store.whenHydrated();
          // Waits out a read in backoff: the sweep holds the click's cutoff
          // and scope versions until the first successful read.
          if (store.isRefreshed) await store.sync();
          else await store.whenRefreshed();
          if (rows.hasList())
            sendUntouched(plan(intents.all(channelIds, clickedAtSec)));
        })().catch(() => {});
      return result;
    },
    async markUnreadLocal(target: ReadTarget) {
      if (target.kind !== "message") {
        touchScope(activityTarget(target));
        marked.add(activityTarget(target));
      }
      try {
        const result = await base.markUnreadLocal(target);
        // A message-level mark has no relay equivalent, so it stays here.
        if (target.kind !== "message")
          send([{ type: "mark_unread", target: activityTarget(target) }]);
        return result;
      } catch (error) {
        const { channelId } = target;
        if (
          target.kind === "thread"
            ? !relayOnlyThread(channelId, target.rootId)
            : target.kind !== "message" ||
              !relayOnlySolo(channelId, target.messageId)
        )
          throw error;
        if (target.kind === "message") {
          touchScope(activityTarget(target));
          marked.add(activityTarget(target));
        }
        return relayOnlyMark(base, rows, store, marked, channelId, [
          { type: "mark_unread", target: activityTarget(target) },
        ])();
      }
    },
    async clearUnreadLocal(target: ReadTarget) {
      if (target.kind !== "message") touchScope(activityTarget(target));
      const sent = target.kind !== "message" ? intents.throughRow(target) : [];
      const captured = captureRowPreviews(rows, sent);
      const result = await base.clearUnreadLocal(target);
      if (sent.length) send(sent, captured);
      return result;
    },
  };
}

/** `base` with the relay's row state, once the store has loaded. Until then,
 * and for any target the relay does not list, `base` answers unchanged. */
export function createActivityUnread({
  base,
  store,
  viewer,
  event,
  projection,
  display = "relay",
  connection = () => 0,
}: ActivityUnreadOptions): UnreadCapability {
  const rows = new RelayRows(store);
  const intents = new ActivityIntents(rows, base, event);
  const marked = new UnreadMarks();
  const send: Send = (sent, captured) => {
    if (sent.length) void store.send(sent, captured).catch(() => {});
  };
  const tagsYou = (id: string) => {
    const found = event(id);
    return !!found && tagsViewer(found, viewer);
  };
  return Object.freeze<UnreadCapability>({
    ...base,
    ...(display === "relay"
      ? rowViews(base, rows, store, event, projection)
      : {}),
    reading: relayReading(
      store,
      base,
      rows,
      intents,
      send,
      tagsYou,
      connection,
    ),
    ...readMarks(base, rows, store, event, display, intents, send, marked),
    ...rowMarks(base, rows, store, event, display, intents, send, marked),
  });
}
