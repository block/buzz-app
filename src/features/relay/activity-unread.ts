/**
 * Relay rows supply both the list and per-message positions after carryover.
 * Verified messages, visit receipts and undo remain local. During migration
 * NIP-RS supplies the list until every carry has settled. Mark as unread on
 * one message rewinds the channel or thread on all devices.
 *
 * Entering a channel sends no intent; reading its latest message on screen
 * does. For what is still unread after that, such as thread replies, only its
 * sidebar row and its share of the Dock go quiet (`SeenRows`). A relay row is
 * seen by its preview, its newest message, so one whose messages were never
 * loaded here is quiet too, until a newer message or a mark as unread.
 */

import {
  ACTIVITY_ELIGIBLE_KINDS,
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
import { hasUnread, type InboxItem, type InboxSnapshot } from "./inbox";
import { compareMessages, eventMs } from "./message-order";
import type { ReadMutationResult } from "./read-state";
import type { ReadTarget } from "./read-state-model";
import { threadReference } from "./thread-reference";
import type {
  InboxMessageProjection,
  MarkChannelsReadThrough,
  MentionActivityItem,
  ReadingHandle,
  RelayUnreadMessages,
  SeenRows,
  ThreadActivityItem,
  ThreadActivitySnapshot,
  UnreadCapability,
  UnreadSnapshot,
} from "./unread";

type EventLookup = (id: string) => RelayEvent | undefined;
type EventSeqLookup = (id: string) => number | undefined;
type MessageProjectionLookup = (
  channelId: string,
  messageId: string,
) => InboxMessageProjection | undefined;

const tag = (event: RelayEvent, name: string) =>
  event.tags.find((entry) => entry[0] === name)?.[1];
const channelOf = (event: RelayEvent) => tag(event, "h");
const tagsViewer = (event: RelayEvent, viewer: string) =>
  event.tags.some(([name, value]) => name === "p" && value === viewer);
/** A message's scope: its thread when it is a reply. */
export function messageScope(
  event: RelayEvent | undefined,
): ActivityTarget | undefined {
  const channelId = event && channelOf(event);
  if (!event || !channelId) return;
  const rootId = threadReference(event)?.rootId;
  return rootId ? { channelId, rootId } : { channelId };
}
/** Also sent to the channel: an "Also send to channel" reply. The relay counts
 * one in the channel only when it answers the thread's root. */
const isBroadcast = (event: RelayEvent) => {
  const ref = threadReference(event);
  return (
    !!ref &&
    ref.parentId === ref.rootId &&
    event.tags.some(([name, value]) => name === "broadcast" && value === "1")
  );
};
/** The relay's rule, so a live message changes a row only when the relay's
 * own list would. */
const isContent = (event: RelayEvent) =>
  ACTIVITY_ELIGIBLE_KINDS.includes(event.kind);

/** A live event as the store's rule reads it, or undefined when it is not a
 * channel message. */
export function liveMessage(event: RelayEvent, viewer: string) {
  const channelId = channelOf(event);
  if (!isContent(event) || !channelId) return;
  const ref = threadReference(event);
  return {
    channelId,
    id: event.id,
    pubkey: event.pubkey,
    createdAt: event.created_at,
    rootId: ref?.rootId,
    parentId: ref?.parentId,
    broadcast: isBroadcast(event),
    agents: agentAudience(event),
    own: event.pubkey === viewer,
    mentionsViewer: tagsViewer(event, viewer),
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

const threadKey = (channelId: string, rootId: string) =>
  `${channelId}:${rootId}`;

/** One relay view of the rows, indexed per channel, rebuilt only when the
 * store's state changes. */
type RowIndex = Readonly<{
  conversation: ReadonlyMap<string, ActivityRow>;
  threads: ReadonlyMap<string, readonly ActivityRow[]>;
  thread: ReadonlyMap<string, ActivityRow>;
  /** Conversations whose row is muted. */
  muted: readonly string[];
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
    thread.set(threadKey(row.channelId, row.id), row);
    const list = threads.get(row.channelId) ?? [];
    list.push(row);
    threads.set(row.channelId, list);
  }
  const index = { conversation, threads, thread, muted };
  rowIndexes.set(rows, index);
  return index;
}

/** Marked unread again after it was read: the row is not seen until read. A
 * muted row never says it is unread, only where it was marked from. A row the
 * NIP-RS carryover flagged was never read on the relay: its position can be
 * later than its preview, but names no message. */
const markedOnRelay = (row: ActivityRow) =>
  !!row.unreadFrom ||
  (row.unread &&
    !!row.preview &&
    !!row.readThrough &&
    (row.readThrough === row.preview.id || row.readPreview === row.preview.id));

/** Whether `row`'s channel has seen its newest message, and none of its
 * messages, older ones included, was marked unread here since. */
export const rowSeen = (row: ActivityRow, seen: SeenRows) => {
  const rootId = row.kind === "thread" ? row.id : undefined;
  return (
    !!row.preview &&
    seen.has(row.channelId, row.preview.id, rootId) &&
    !seen.marked(row.channelId, rootId)
  );
};

/** Where the relay's list places its unread mentions this device may not hold:
 * in the row each is the newest message of. A muted row never says it is
 * unread. One that is also sent to the channel belongs to its thread; one that
 * rows of two channels name is in neither. */
export function previewMentions({
  rows,
  mentions,
}: ActivityState): ReadonlyMap<string, ActivityTarget> {
  const unread = new Set(mentions);
  const places = new Map<string, ActivityTarget>();
  const unclear = new Set<string>();
  if (unread.size)
    for (const row of rows.values()) {
      const id = row.preview?.id;
      if (!id || !unread.has(id) || !(row.unread || row.muted)) continue;
      const place = places.get(id);
      if (place && place.channelId !== row.channelId) unclear.add(id);
      if (row.kind === "thread")
        places.set(id, { channelId: row.channelId, rootId: row.id });
      else if (!place) places.set(id, { channelId: row.channelId });
    }
  for (const id of unclear) places.delete(id);
  return places;
}

/** The unread messages the relay's list names in a channel: each unread row's
 * newest one, and the mentions whose channel is known. */
export function relayUnreadMessages(
  store: ActivityStore,
  event: EventLookup,
): RelayUnreadMessages {
  let cached: { state: ActivityState; ids: ReadonlySet<string> } | undefined;
  const loaded = ({ status }: ActivityState) =>
    status === "ready" || status === "stale";
  return {
    primary: () => store.isCarried,
    async ready() {
      await store.whenHydrated();
      if (!loaded(store.snapshot())) await store.whenRead();
    },
    refresh: store.syncNow,
    freshness() {
      const state = store.snapshot();
      if (store.isCarried && loaded(state))
        return state.status === "ready" ? "observed" : "stale";
    },
    mention(id, createdAt, seq) {
      const state = store.snapshot();
      if (!store.isCarried || !loaded(state) || !state.mentions) return;
      if (state.mentions.includes(id)) return true;
      if (coversMention(state, createdAt, seq)) return false;
    },
    subscribe(channels, listener) {
      let previous = store.snapshot();
      let carried = store.isCarried;
      return store.subscribe(() => {
        if (!store.isCarried) return;
        const next = store.snapshot();
        const all =
          !carried ||
          previous.status !== next.status ||
          previous.mentionsAfter !== next.mentionsAfter ||
          previous.mentionsCoveredSeq !== next.mentionsCoveredSeq ||
          previous.mentions !== next.mentions;
        const before = previous;
        previous = next;
        carried = true;
        if (all) return listener();
        // Rows without verified history have no message projections to
        // invalidate. The sidebar reads those directly from the store.
        if (!channels.size || before === next) return;
        const old = indexRows(before.rows);
        const current = indexRows(next.rows);
        const changed = new Set<string>();
        for (const id of channels) {
          const prior = old.threads.get(id);
          const threads = current.threads.get(id);
          if (
            old.conversation.get(id) !== current.conversation.get(id) ||
            prior?.length !== threads?.length ||
            threads?.some((row, i) => row !== prior?.[i])
          )
            changed.add(id);
        }
        if (changed.size) listener(changed);
      });
    },
    position(channelId, rootId) {
      const state = store.snapshot();
      if (!store.isCarried || !loaded(state)) return;
      const index = indexRows(state.rows);
      return rootId
        ? index.thread.get(threadKey(channelId, rootId))
        : index.conversation.get(channelId);
    },
    in(channelId) {
      const state = store.snapshot();
      const { rows, mentions } = state;
      const { conversation, threads } = indexRows(rows);
      const placed = previewMentions(state);
      const own = conversation.get(channelId);
      // A message held here says which channel it is in.
      const elsewhere = (id: string) => {
        const found = event(id);
        return !!found && channelOf(found) !== channelId;
      };
      return [
        ...[...(own ? [own] : []), ...(threads.get(channelId) ?? [])].flatMap(
          (row) =>
            row.preview &&
            (row.unread || placed.has(row.preview.id)) &&
            !elsewhere(row.preview.id)
              ? [row.preview]
              : [],
        ),
        ...(mentions ?? []).flatMap((id) => {
          const found = event(id);
          return found && channelOf(found) === channelId
            ? [{ id, createdAt: found.created_at }]
            : [];
        }),
      ];
    },
    has(messageId) {
      const state = store.snapshot();
      if (!loaded(state)) return true;
      if (cached?.state !== state) {
        const ids = new Set(state.mentions);
        for (const row of state.rows.values())
          if (row.unread && row.preview) ids.add(row.preview.id);
        cached = { state, ids };
      }
      return cached.ids.has(messageId);
    },
    marked(channelId, rootId) {
      const { conversation, thread } = indexRows(store.snapshot().rows);
      return [
        conversation.get(channelId),
        thread.get(threadKey(channelId, rootId)),
      ].some((row) => !!row && markedOnRelay(row));
    },
    rows: () => store.snapshot().rows,
  };
}

/** Relay-known anchor for `mark_through`: the live preview, otherwise the
 * previous read anchor. After a rewind and deletion of the only message,
 * the relay still accepts the message it names in unread_from. */
const relayRowAnchor = (row: ActivityRow | undefined) =>
  row?.preview?.id ?? row?.readThrough ?? row?.unreadFrom;

/** Whether a listed conversation row has a message that `mark_through` can
 * later clear: a relay anchor or a local message the relay never previews. */
const canClearRow = (row: ActivityRow, base: UnreadSnapshot) =>
  !!(relayRowAnchor(row) ?? base.latestMessage?.id);

/** Whether a relay-listed channel target has no clearable message yet. */
function unmarkableRelayChannel(
  rows: RelayRows,
  base: UnreadCapability,
  target: ReadTarget,
) {
  if (target.kind !== "channel" || !rows.hasList()) return false;
  const row = rows.row(target);
  return !!row && !canClearRow(row, base.snapshot(target));
}

/** A channel's unread from its relay row, in its top-level fields and its
 * sidebar row alike, so every caller (the row, Mark as read or unread,
 * Escape, archived DMs) agrees. Message counts stay local; the relay decides
 * whether the channel is unread. A muted row keeps local attention, since a
 * mention gets through a mute. `seen` quiets `row` alone. */
function channelSnapshot(
  base: UnreadSnapshot,
  row: ActivityRow,
  seen: boolean,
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
  // Marked unread here, the row shows the whole channel, seen or not.
  const shown =
    base.manual === "none"
      ? relayCounts(base.row ?? base, {
          unread: row.unread && !seen,
          muted: row.muted,
        })
      : counted;
  return Object.freeze({
    ...base,
    position: row,
    observedCount: observed,
    attentionCount: attention,
    manual: kept ? base.manual : "none",
    ...(canClearRow(row, base) ? {} : { canMarkUnread: false as const }),
    row: Object.freeze({
      observedCount: Math.max(shown.observed, marks.count),
      attentionCount: Math.max(shown.attention, marks.attention),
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
      position: row,
      observedCount: observed,
      attentionCount: attention,
      manual: "none",
      row: projectedRow,
    });
  }
  return Object.freeze({
    ...base,
    position: row,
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
function relayCounts(
  base: Pick<UnreadSnapshot, "observedCount" | "attentionCount">,
  row: Pick<ActivityRow, "unread" | "muted">,
) {
  const attention = row.unread || row.muted ? (base.attentionCount ?? 0) : 0;
  const counts = row.unread || attention > 0;
  const observed = counts ? Math.max(1, base.observedCount ?? 0, attention) : 0;
  return { observed, attention };
}

/** Whether the relay says this target was read: its row is listed, not
 * unread and not muted (a muted row's mentions still count locally). */
const readOnRelay = (row: ActivityRow | undefined) =>
  !!row && !row.unread && !row.muted;

/** Whether the relay lists this target unread: a muted row never counts as
 * unread, even if a malformed response sets both flags. */
const unreadOnRelay = (row: ActivityRow | undefined) =>
  !!row && row.unread && !row.muted;

/** Maximum author-clock skew the relay accepts (seconds), matching
 * `LIVE_RESUME_LAG` in `unread.ts`. Bounds author `createdAt` against relay
 * arrival `mentionsAfter` so a fast-clock mention is never cleared early. */
const MENTION_CLOCK_SKEW_SECS = 900;

type MentionWindow = Pick<
  ActivityState,
  "mentionsAfter" | "mentionsCoveredSeq" | "mentionsReadAt"
>;

type MentionState = MentionWindow & Readonly<{ ids: ReadonlySet<string> }>;

/** Absence can clear a mention only if the settled read covered it. */
function coversMention(
  { mentionsAfter, mentionsCoveredSeq, mentionsReadAt }: MentionWindow,
  createdAt: number,
  seq: number | undefined,
) {
  if (mentionsCoveredSeq === undefined) return false;
  if (
    (seq === undefined || seq > mentionsCoveredSeq) &&
    mentionsReadAt !== undefined &&
    createdAt >= mentionsReadAt - MENTION_CLOCK_SKEW_SECS
  )
    return false;
  return (
    mentionsAfter !== undefined &&
    createdAt > mentionsAfter + MENTION_CLOCK_SKEW_SECS
  );
}

type RelayContext = Readonly<{
  base: UnreadCapability;
  index: RowIndex;
  mentions: MentionState | undefined;
  event: EventLookup;
  eventSeq: EventSeqLookup | undefined;
}>;

/** The relay row enclosing `messageId` (thread row for replies, conversation
 * row for top-level messages) and its resolved thread root, falling back to
 * `fallbackRootId` when the event is not locally held. */
function messageRow(
  { index, event }: RelayContext,
  channelId: string,
  messageId: string,
  fallbackRootId?: string,
) {
  const found = event(messageId);
  const rootId = found ? threadReference(found)?.rootId : fallbackRootId;
  return {
    rootId,
    row: rootId
      ? index.thread.get(threadKey(channelId, rootId))
      : index.conversation.get(channelId),
  };
}

/** Whether the relay definitively says `message` (a mention) is read: named
 * `unread_mentions` IDs (already excluding pending local marks) win ahead of
 * row flags so a broadcast read in its thread cannot hide an older top-level
 * mention; otherwise an enclosing unmuted read row or a settled `since` read
 * covering its arrival clears this eligible-kind message. */
function mentionReadOnRelay(
  ctx: RelayContext,
  channelId: string,
  message: Readonly<{ id: string; createdAt: number }>,
  fallbackRootId?: string,
): boolean {
  const { mentions, event, eventSeq } = ctx;
  if (mentions?.ids.has(message.id)) return false;
  if (readOnRelay(messageRow(ctx, channelId, message.id, fallbackRootId).row))
    return true;
  if (
    !mentions ||
    !coversMention(mentions, message.createdAt, eventSeq?.(message.id))
  )
    return false;
  const found = event(message.id);
  return !!found && isContent(found);
}

/** Whether `unread_mentions` names `messageId` unread (after pending local
 * clearances) and (for sidebar/Dock rows) it is unseen. */
function mentionUnreadOnRelay(
  ctx: RelayContext,
  channelId: string,
  messageId: string,
  fallbackRootId?: string,
  seen?: SeenRows,
): boolean {
  if (!ctx.mentions?.ids.has(messageId)) return false;
  const { rootId } = messageRow(ctx, channelId, messageId, fallbackRootId);
  return !seen?.has(channelId, messageId, rootId);
}

/** Whether an Inbox item is read on the relay. A non-broadcast reply in a DM
 * thread leaves the DM conversation row read while flagging its thread row
 * unread, so DM items must also check their matching (or listed) thread rows.
 * Mention-only items (including muted threads whose only evidence is mentions,
 * with no explicit thread mark or active participation) also honor
 * `unread_mentions` so named mentions win ahead of row flags and reads in
 * muted or busy channels sync. */
function itemReadOnRelay(
  ctx: RelayContext,
  item: InboxItem,
  mentionsOnly: boolean,
): boolean {
  const fallbackRootId =
    item.target.kind === "thread" ? item.target.rootId : item.rootId;
  const hasNamedMention = () =>
    item.messages.some(
      (message) => message.mentioned && ctx.mentions?.ids.has(message.id),
    );
  const allMentionsRead = () =>
    item.messages.length > 0 &&
    item.messages.every(
      (message) =>
        message.mentioned &&
        mentionReadOnRelay(ctx, item.channelId, message, fallbackRootId),
    );
  if (item.target.kind !== "channel" && !item.timeline) {
    const rootId =
      item.target.kind === "thread" ? item.target.rootId : item.rootId;
    if (rootId) {
      if (mentionsOnly && hasNamedMention()) return false;
      const row = ctx.index.thread.get(threadKey(item.channelId, rootId));
      if (readOnRelay(row)) return true;
      if (mentionsOnly) return allMentionsRead();
      if (!row?.muted) return false;
      if (
        ctx.base.snapshot({
          kind: "thread",
          channelId: item.channelId,
          rootId,
        }).manual !== "none" ||
        (!item.unfollowed && !!ctx.base.following?.(item.channelId, rootId))
      )
        return false;
      return allMentionsRead();
    }
  }
  const isMentionItem =
    mentionsOnly || (item.target.kind === "message" && !item.timeline);
  if (isMentionItem && hasNamedMention()) return false;
  const conversation = ctx.index.conversation.get(item.channelId);
  if (!readOnRelay(conversation)) return isMentionItem && allMentionsRead();
  if (conversation?.kind !== "dm") return true;
  if (item.rootId) {
    const thread = ctx.index.thread.get(threadKey(item.channelId, item.rootId));
    if (thread && !readOnRelay(thread)) return false;
  }
  return !ctx.index.threads.get(item.channelId)?.some(unreadOnRelay);
}

const locallyUnread = (item: InboxItem) =>
  item.unreadCount > 0 || item.manual || !!item.moreUnread;

/** Whether the relay lists unread the row `item` stands for: its thread's, or
 * a DM's or Solo chat's own. A channel's row can't say which of its messages
 * is unread, so an item for one top-level message relies on `unread_mentions`. */
function itemUnreadOnRelay(
  item: InboxItem,
  index: RowIndex,
  quiet: (row: ActivityRow) => boolean,
  unread: (row: ActivityRow) => boolean,
): boolean {
  if (item.target.kind !== "channel" && !item.timeline) {
    const rootId =
      item.target.kind === "thread" ? item.target.rootId : item.rootId;
    const row = rootId
      ? index.thread.get(threadKey(item.channelId, rootId))
      : undefined;
    return !!row && unread(row) && !quiet(row);
  }
  const conversation = index.conversation.get(item.channelId);
  if (conversation && unread(conversation))
    return conversation.kind !== "solo" || !quiet(conversation);
  // A DM's replies share its item. A Solo chat's threads have their own.
  return (
    conversation?.kind === "dm" &&
    !!index.threads.get(item.channelId)?.some(unread)
  );
}

/** Re-anchor an Inbox item's representative message, navigation scope
 * (`rootId`/`rootUnknown`/`threadOnly`) and preview to a non-empty ordered
 * subset of messages (oldest-to-newest). */
function retargetItem(
  item: InboxItem,
  selected: readonly Readonly<{ id: string }>[],
  projection: MessageProjectionLookup | undefined,
  fields: {
    unreadCount: number;
    manual?: boolean;
    mention: InboxItem | undefined;
    muted: InboxItem | undefined;
  },
): InboxItem {
  const representative = selected[0] as Readonly<{ id: string }>;
  const shown = selected[selected.length - 1] as Readonly<{ id: string }>;
  const { moreUnread: _, ...rest } = item;
  const rep = projection?.(item.channelId, representative.id);
  const extra = {
    unreadCount: fields.unreadCount,
    ...(fields.manual !== undefined ? { manual: fields.manual } : {}),
    mention: fields.mention,
    ...(fields.muted !== undefined ? { muted: fields.muted } : {}),
  };
  if (!rep)
    return Object.freeze({
      ...rest,
      messageId: representative.id,
      ...extra,
    });
  const {
    rootId: _rootId,
    rootUnknown: _rootUnknown,
    threadOnly: _threadOnly,
    ...baseRest
  } = rest;
  const repRoot =
    item.target.kind === "thread" ? item.target.rootId : rep.rootId;
  const dm = item.target.kind === "channel";
  const threadOnly =
    dm &&
    !!repRoot &&
    selected.every(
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
      : {}),
    messageId: representative.id,
    ...(repRoot
      ? { rootId: repRoot }
      : rep.reply
        ? { rootUnknown: true as const }
        : {}),
    ...(threadOnly ? { threadOnly: true as const } : {}),
    ...extra,
  });
}

/** An item, and its muted and mention projections, shown unread once the relay
 * lists its row or one of its mentions as unread, as when another device
 * flagged it: local evidence alone has it read. */
function relayUnread(
  ctx: RelayContext,
  item: InboxItem,
  quiet: (row: ActivityRow) => boolean,
  projection?: MessageProjectionLookup,
  unread: (row: ActivityRow) => boolean = unreadOnRelay,
  seen?: SeenRows,
  mentionsOnly = false,
): InboxItem {
  const mention =
    item.mention &&
    relayUnread(ctx, item.mention, quiet, projection, unread, seen, true);
  const muted =
    item.muted &&
    relayUnread(ctx, item.muted, quiet, projection, unread, seen, mentionsOnly);
  const fallbackRootId =
    item.target.kind === "thread" ? item.target.rootId : item.rootId;
  const unreadMentions = ctx.mentions
    ? item.messages.filter(
        (message) =>
          message.mentioned &&
          mentionUnreadOnRelay(
            ctx,
            item.channelId,
            message.id,
            fallbackRootId,
            seen,
          ),
      )
    : [];
  const rowUnread =
    !mentionsOnly && itemUnreadOnRelay(item, ctx.index, quiet, unread);
  if (
    locallyUnread(item) ||
    (!rowUnread &&
      unreadMentions.length === 0 &&
      !(mention && hasUnread(mention)))
  )
    return mention === item.mention && muted === item.muted
      ? item
      : Object.freeze({
          ...item,
          mention,
          ...(muted !== undefined ? { muted } : {}),
        });
  const unreadCount = Math.max(1, unreadMentions.length);
  if (!rowUnread) {
    const selected =
      unreadMentions.length > 0
        ? unreadMentions
        : mention && hasUnread(mention)
          ? [{ id: mention.messageId }]
          : undefined;
    if (selected)
      return retargetItem(item, selected, projection, {
        unreadCount,
        mention,
        muted,
      });
  }
  return Object.freeze({
    ...item,
    unreadCount,
    mention,
    ...(muted !== undefined ? { muted } : {}),
  });
}

/** An item, and its muted and mention projections, shown read once the relay
 * lists its row (or mentions) as read. It stays in the Inbox, as the NIP-RS
 * path keeps recent read conversations: Activity's own filter decides whether
 * a read one shows. */
function relayRead(
  ctx: RelayContext,
  item: InboxItem,
  isMarked: (channelId: string, messageId: string) => boolean,
  projection?: MessageProjectionLookup,
  mentionsOnly = false,
): InboxItem {
  const mention =
    item.mention && relayRead(ctx, item.mention, isMarked, projection, true);
  const muted =
    item.muted &&
    relayRead(ctx, item.muted, isMarked, projection, mentionsOnly);
  if (!itemReadOnRelay(ctx, item, mentionsOnly) || !locallyUnread(item))
    return mention === item.mention && muted === item.muted
      ? item
      : Object.freeze({
          ...item,
          mention,
          ...(muted !== undefined ? { muted } : {}),
        });
  const { moreUnread: _, ...rest } = item;
  // Messages marked unread on this device stay unread: the mark is device-only.
  const marked = item.messages.filter(({ id }) => isMarked(item.channelId, id));
  if (marked.length)
    return retargetItem(item, marked, projection, {
      unreadCount: marked.length,
      manual: true,
      mention,
      muted,
    });
  return Object.freeze({
    ...rest,
    unreadCount: 0,
    manual: false,
    mention,
    ...(muted !== undefined ? { muted } : {}),
  });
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
  /** Incoming-delivery sequence of a retained event from `createUnread`, so
   * mentions arriving after the last `since` read started are never cleared. */
  eventSeq?: EventSeqLookup;
  /** Current admission sequence watermark from `createUnread`, captured before
   * local saves so mentions arriving during or after a read stay unread. */
  evidenceSeq?: () => number;
  /** Changes whenever `event(id)` may resolve a new channel, for indexing
   * unread-mention channels once per mention/evidence change. */
  eventsRevision?: () => number;
  /** Folded Inbox preview and verified root lookup from `createUnread`, so
   * device-marked previews reuse the exact same projection as `inbox()`. */
  projection?: MessageProjectionLookup;
  /** What `createUnread`'s channel rows have seen. */
  seen: SeenRows;
  /** Newest non-quiet, non-self retained reply in a DM thread, for when the
   * relay row's preview is the viewer's own message without `unread_from`. */
  dmThreadReply?: (
    channelId: string,
    rootId: string,
  ) => InboxMessageProjection | undefined;
  /** Raw local Inbox subscription (bypassing the session wrapper that opens
   * an Inbox view and retains DM/Solo previews). */
  subscribeInboxProjection?: (listener: () => void) => () => void;
  /** Per-channel fold revision from `createUnread`, so DM thread previews
   * refresh when an older reply is edited. */
  channelRevision?: (channelId: string) => number;
  /** Channel evidence change notifications from `createUnread`. */
  subscribeChannelChanges?: (
    listener: (channelIds?: ReadonlySet<string>) => void,
  ) => () => void;
  /** Verified local DM check from channel metadata, so a relay row cannot
   * relabel a non-DM channel as a DM. */
  isDm?: (channelId: string) => boolean;
  quietAgents?: {
    suppress(row: ActivityRow): boolean;
    onChange(listener: () => void): void;
  };
  /** `"relay"` (default) shows relay row state in the UI; `"local"` keeps
   * NIP-RS row state while still forwarding marks to the relay store. */
  display?: "local" | "relay";
  /** Changes when the relay connection does, so a repeated read is sent
   * again once rows may be stale. */
  connection?: () => unknown;
  /** `createUnread`'s batch save of read positions for channels only the
   * relay's list shows unread; Mark all as read follows it with their relay
   * marks. */
  markChannelsReadThrough: MarkChannelsReadThrough;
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
      ? rows.thread.get(threadKey(target.channelId, target.rootId))
      : rows.conversation.get(target.channelId);
  }

  all() {
    return [...this.store.snapshot().rows.values()];
  }

  /** Whether the relay counts any mention unread. */
  hasMentions() {
    return (this.store.snapshot().totals?.mention ?? 0) > 0;
  }

  /** Relay-named unread mention IDs, when supplied. */
  mentions() {
    return this.store.snapshot().mentions;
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

/** Maximum ordinary timeline anchors, before a separate reminder:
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
    private readonly includeReminder: (row: ActivityRow) => boolean,
  ) {}

  /** A reminder can keep a row unread behind a quiet or self-authored preview.
   * A whole Activity read covers that exact relay anchor even if it is
   * absent locally. Capture it before the save, alongside the usual plan. */
  private prefixes(
    target: ReadTarget,
    anchors: string[],
    wholeItem: boolean,
  ): ReadIntent[] {
    const row = wholeItem ? this.rows.row(target) : undefined;
    if (
      row?.unread &&
      (row.kind === "thread" || row.kind === "solo") &&
      row.unreadFrom &&
      !anchors.includes(row.unreadFrom) &&
      this.includeReminder(row)
    )
      anchors.push(row.unreadFrom);
    return anchors.map((messageId) => ({
      type: "mark_through",
      target: activityTarget(target),
      messageId,
    }));
  }

  /** Anchors for a timeline batch mark: the relay row's preview when `ids`
   * holds it (so the true latest arrival is never dropped behind fast-clock
   * messages) or another Activity item does (a Solo chat's newest message can
   * be the root of a thread listed on its own), then the newest message and up
   * to `MAX_TIMELINE_ANCHORS` newest ones within the author clock skew window. */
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
    const elsewhere = () =>
      this.base
        .inbox()
        .items.some(
          (item) =>
            item.channelId === channelId &&
            !item.timeline &&
            item.messageIds.includes(previewId ?? ""),
        );
    const preview =
      known.find(({ id }) => id === previewId) ??
      (previewId && elsewhere() ? { id: previewId } : undefined);
    const recent = known.filter(
      (entry) => newest.createdAt - entry.createdAt <= TIMELINE_SKEW_SECS,
    );
    const anchors = (
      preview ? [preview, ...recent.filter((e) => e !== preview)] : recent
    )
      .slice(0, MAX_TIMELINE_ANCHORS)
      .map(({ id }) => id);
    return this.prefixes({ kind: "channel", channelId }, anchors, true);
  }

  /** A whole-row read prefers a relay anchor to the latest local message,
   * which may be a reply in a different scope. */
  throughRow(target: ReadTarget): ReadIntent[] {
    const messageId =
      relayRowAnchor(this.rows.row(target)) ??
      this.base.snapshot(target).latestMessage?.id;
    return messageId
      ? [{ type: "mark_through", target: activityTarget(target), messageId }]
      : [];
  }

  /** Scopes of locally held relay-named unread mentions, computed once per sweep. */
  private mentionScopes() {
    const scopes = new Set<string>();
    for (const id of this.rows.mentions() ?? []) {
      const scope = this.scope(id);
      if (scope) scopes.add(scopeKeyOf(scope));
    }
    return scopes;
  }

  /** Whether a read sweeps this row: unread on the relay; or a read row that
   * still holds a relay-named unread mention (such as a channel cleared by a
   * broadcast read in its thread); or muted and not read through its preview
   * while the relay counts a mention unread, since a muted row never says it
   * holds one; or, before carryover lands, unread in NIP-RS (the pending
   * `carry_unread` may make it unread, and the mark queues after it). */
  private sweeps(row: ActivityRow, mentionScopes: ReadonlySet<string>) {
    if (row.unread) return true;
    if (mentionScopes.has(scopeKeyOf(activityTarget(rowTarget(row)))))
      return true;
    if (
      row.muted &&
      row.preview &&
      row.readThrough !== row.preview.id &&
      row.readPreview !== row.preview.id &&
      this.rows.hasMentions()
    )
      return true;
    if (this.rows.carried()) return false;
    const local = this.base.snapshot(rowTarget(row));
    return local.manual !== "none" || (local.observedCount ?? 0) > 0;
  }

  /** A whole channel: its timeline and each of its threads a read sweeps, as
   * the local channel read covers its replies. */
  channel(channelId: string): ReadIntent[] {
    const mentionScopes = this.mentionScopes();
    const threads = this.rows.index().threads.get(channelId) ?? [];
    return [
      ...this.throughRow({ kind: "channel", channelId }),
      ...threads
        .filter((row) => this.sweeps(row, mentionScopes))
        .flatMap((row) => this.throughRow(rowTarget(row))),
    ];
  }

  /** Every unread row Mark all as read clears, read through its preview:
   * those in `channelIds` when given, otherwise the whole community. With
   * `beforeSec` (a cold load after the click), only rows that arrived before
   * the click's second: one from that second may be newer than anything shown,
   * so it stays unread. */
  all(channelIds?: ReadonlySet<string>, beforeSec?: number): ReadIntent[] {
    const mentionScopes = this.mentionScopes();
    return this.rows
      .all()
      .filter((row) => !channelIds || channelIds.has(row.channelId))
      .filter((row) => this.sweeps(row, mentionScopes))
      .filter((row) => beforeSec === undefined || row.at < beforeSec)
      .flatMap((row) => this.throughRow(rowTarget(row)));
  }

  /** A message's scope: its thread when it is a reply. */
  scope(id: string): ActivityTarget | undefined {
    return messageScope(this.event(id));
  }

  /** Where Mark as unread on a message applies: the thread it was marked in
   * (`viewRoot`), otherwise the channel when its timeline shows the message,
   * otherwise the message's thread. */
  unreadScope(
    channelId: string,
    messageId: string,
    viewRoot?: string,
  ): ActivityTarget {
    const found = this.event(messageId);
    if (!found) return { channelId };
    const root = threadReference(found)?.rootId;
    if (viewRoot && viewRoot === (root ?? messageId))
      return { channelId, rootId: viewRoot };
    return !root || this.counts({ kind: "channel", channelId }, found)
      ? { channelId }
      : { channelId, rootId: root };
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

  /** Whether reading `ids` reads `messageId`: one of them, or a reply below. */
  reads(ids: readonly string[], messageId: string) {
    const seen = new Set<string>();
    let id: string | undefined = messageId;
    while (id && !seen.has(id)) {
      if (ids.includes(id)) return true;
      seen.add(id);
      const found = this.event(id);
      id = found && threadReference(found)?.parentId;
    }
    return false;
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
    return !ref || isBroadcast(event);
  }

  /** Whether a message is for agents only: the relay never counts one as
   * unread. */
  forAgents(messageId: string) {
    const found = this.event(messageId);
    return !!found && agentAudience(found);
  }

  /** A read through `messageId`. The local read covers every message with an
   * earlier author time, but the relay reads by arrival: when the row previews
   * one of those, a late arrival, it is read through that too. */
  through(
    target: ReadTarget,
    messageId: string,
    wholeItem = false,
  ): ReadIntent[] {
    if (target.kind === "message") return this.messages([target.messageId]);
    const last = this.event(messageId);
    const previewId = this.rows.row(target)?.preview?.id;
    const preview = previewId ? this.event(previewId) : undefined;
    const late =
      last &&
      preview &&
      preview.id !== messageId &&
      preview.created_at <= last.created_at;
    return this.prefixes(
      target,
      [messageId, ...(late ? [preview.id] : [])],
      wholeItem,
    );
  }
}

const EMPTY_MENTION_ORDER: ReadonlyMap<string, number> = new Map();
const mentionIndexCache = new WeakMap<
  readonly string[],
  ReadonlyMap<string, number>
>();
/** Maps each relay-named mention ID to its newest-first index, built once per
 * frozen `state.mentions` array so repeated reads never copy the list. */
function mentionOrder(
  ids: readonly string[] | undefined,
): ReadonlyMap<string, number> {
  if (!ids?.length) return EMPTY_MENTION_ORDER;
  let order = mentionIndexCache.get(ids);
  if (!order) {
    order = new Map(ids.map((id, index) => [id, index]));
    mentionIndexCache.set(ids, order);
  }
  return order;
}

type ReadCapture = Readonly<{
  named: ReadonlyMap<string, number>;
  seq: number | undefined;
  wholeRow: boolean;
  /** Row preview IDs captured before awaiting local saves, keyed by scope. */
  previews: ReadonlyMap<string, string | undefined>;
}>;

type PendingThrough = {
  intent: ReadIntent;
  named: ReadonlyMap<string, number>;
  /** Smallest newest-first index in `named` covered by this mark (0 for
   * whole-row, or the anchor's index when the anchor is named; undefined when
   * covering older held named mentions by `anchorAt`). */
  fromIndex: number | undefined;
  /** Admission watermark covered by whole-row marks; undefined for partial marks. */
  seq: number | undefined;
  /** Anchor author time for non-preview, non-named partial marks, applied only
   * to held mentions already present in `named` at click time. */
  anchorAt: number | undefined;
  /** Exclusive upper author-time bound set when a later `mark_unread` from an
   * unlisted message narrows this mark to strictly older mentions. */
  beforeAt?: number | undefined;
};

type Send = (
  intents: readonly ReadIntent[],
  captured?: ReadonlyMap<ReadIntent, CapturedRowPreview>,
  read?: ReadCapture,
) => Promise<void>;

type MessageMark = {
  readonly messageId: string;
  readonly scope: ActivityTarget;
  /** What was sent; undefined for a mark the cached list already had. */
  readonly intent: ReadIntent | undefined;
  /** The visits to its channel open when it was marked. One that leaves while
   * a read saves still counts. */
  readonly visits: WeakSet<object>;
  /** The message the row was read through before the mark, unless the row was
   * already unread then: reading through it again reads nothing new. */
  readonly through: string | undefined;
  /** The row's read position, just before this message, when the relay gave
   * the message as `unreadFrom`. */
  namedAt?: number | undefined;
  /** This window's last save of the message's mark, or `opened` for one a
   * restart left: another window may have saved a newer one. */
  revision?: number | "opened" | undefined;
  /** Its save has not finished. */
  saving?: boolean;
};

/** Messages marked unread. The visit that marked one never reads its scope on
 * the relay, so staying at the bottom, or a new message arriving, does not
 * undo the mark on every device. */
class MessageMarks {
  private readonly visits = new Map<object, string>();
  /** By scope and message: one message can be marked in two places. */
  private readonly marks = new Map<string, MessageMark>();
  constructor(
    private readonly base: UnreadCapability,
    private readonly rows: RelayRows,
    private readonly store: ActivityStore,
    private readonly intents: ActivityIntents,
    private readonly display: "local" | "relay",
  ) {}

  visit(visit: object, channelId: string) {
    this.visits.set(visit, channelId);
  }

  leave(visit: object) {
    this.visits.delete(visit);
  }

  private key(scope: ActivityTarget, messageId: string) {
    return `${scopeKeyOf(scope)}:${messageId}`;
  }

  /** Call before the mark is saved, so a read on another device meanwhile
   * does not clear it, and the result with what was, if anything. */
  add(messageId: string, intent: ReadIntent) {
    const scope = intent.target;
    const visits = [...this.visits].filter(([, id]) => id === scope.channelId);
    const row = this.rows.row(readTarget(scope));
    const [earlier] = this.unread(scope);
    const key = this.key(scope, messageId);
    const previous = this.marks.get(key);
    const mark: MessageMark = {
      messageId,
      scope,
      intent,
      visits: new WeakSet(visits.map(([visit]) => visit)),
      through: earlier
        ? earlier.through
        : row?.unread
          ? undefined
          : row?.readThrough,
      saving: true,
    };
    this.marks.set(key, mark);
    return (saved?: ReadMutationResult) => {
      mark.saving = false;
      if (saved)
        for (const other of this.marks.values())
          if (other.messageId === messageId) other.revision = saved.revision;
      // Marked again since: that mark has its own save.
      if (saved || this.marks.get(key) !== mark) return;
      if (previous) this.marks.set(key, previous);
      else this.marks.delete(key);
    };
  }

  /** Follows the marks a restart left, from the list saved before it; or, for
   * a `message` whose mark in one place ended, those in its other places. */
  restore(message?: string, revision: MessageMark["revision"] = "opened") {
    for (const row of this.store.rowsMarkedUnread()) {
      const messageId = row.unreadFrom;
      const scope = activityTarget(rowTarget(row));
      if (!messageId || readOnRelay(row)) continue;
      if (this.marks.has(this.key(scope, messageId))) continue;
      if (message && message !== messageId) continue;
      this.marks.set(this.key(scope, messageId), {
        messageId,
        scope,
        intent: undefined,
        visits: new WeakSet(),
        through: undefined,
        namedAt: row.readAt,
        revision,
      });
    }
  }

  private saved({ scope, messageId }: MessageMark) {
    return !!this.base.attention(scope.channelId, messageId).marked;
  }

  /** The marks in `target` not read since. */
  private unread(target: ActivityTarget) {
    const key = scopeKeyOf(target);
    return [...this.marks.values()].filter(
      (mark) => scopeKeyOf(mark.scope) === key && this.saved(mark),
    );
  }

  /** Whether `visit` must not read `target`: a message was marked unread in
   * it during the visit, saved or still saving, and has not been read since. */
  holds(target: ActivityTarget, visit: object) {
    const key = scopeKeyOf(target);
    return [...this.marks.values()].some(
      (mark) =>
        scopeKeyOf(mark.scope) === key &&
        mark.visits.has(visit) &&
        (mark.saving || this.saved(mark)),
    );
  }

  /** Whether only `mark` keeps its row unread on the relay: it is still to be
   * sent to a read row, or the relay took it and names its message. A muted
   * row may hide that it is unread, so it is not taken for read. */
  private rewinds({ scope, messageId, intent }: MessageMark) {
    const row = this.store.confirmedRow(scope);
    if (!row || !intent) return false;
    return row.unreadFrom
      ? row.unreadFrom === messageId && this.store.applied(intent)
      : readOnRelay(row) && this.store.queued(intent);
  }

  /** Call before a read of `ids`, and the result once it is saved, with those
   * read, for what to send: them and, when the read takes `replies` too, the
   * marks this cleared on replies below them. `mark_read` leaves a row marked
   * unread, so when the last mark in a scope is what the row is unread from,
   * the row is read again through where it was read before the mark. Otherwise
   * it stays unread until its bottom is reached. */
  track(
    ids: readonly string[],
    replies = false,
  ): (read: readonly string[]) => ReadIntent[] {
    const before = [...this.marks].filter(
      ([, mark]) =>
        (replies
          ? this.intents.reads(ids, mark.messageId)
          : ids.includes(mark.messageId)) && this.saved(mark),
    );
    return (read) => {
      const cleared = before.flatMap(([key, mark]) =>
        this.marks.get(key) === mark && !this.saved(mark) ? [mark] : [],
      );
      const again = new Map<string, ReadIntent>();
      for (const mark of cleared) {
        const { scope, through } = mark;
        if (through && this.rewinds(mark) && !this.unread(scope).length)
          again.set(scopeKeyOf(scope), {
            type: "mark_through",
            target: scope,
            messageId: through,
          });
        this.marks.delete(this.key(scope, mark.messageId));
      }
      const messages = new Set([...read, ...cleared.map((m) => m.messageId)]);
      return [...again.values(), ...this.intents.messages([...messages])];
    };
  }

  /** Clears each mark the relay shows was read, as on another device, in a list
   * read started after it took the mark: the row is read, or it no longer gives
   * the message as `unreadFrom` and was read through it or to a later second.
   * Any other stays until it is read here. In shadow mode only its hold ends;
   * what this device shows is not the relay's to change. */
  settle() {
    for (const [key, mark] of [...this.marks]) {
      const { messageId, scope, intent } = mark;
      const row = this.store.confirmedRow(scope);
      if (!row) continue;
      if (row.unreadFrom === messageId) mark.namedAt = row.readAt;
      if (!this.store.readSince(intent)) continue;
      const reached =
        !row.unreadFrom &&
        mark.namedAt !== undefined &&
        (row.readThrough === messageId ||
          (row.readAt !== undefined && row.readAt > mark.namedAt));
      if (!readOnRelay(row) && !reached) continue;
      // While this mark is still listed, so its own place is not taken again.
      if (this.display === "relay") this.restore(messageId, mark.revision);
      this.marks.delete(key);
      if (
        this.display === "relay" &&
        // Marked in its other place too, it stays marked for that one.
        ![...this.marks.values()].some((m) => m.messageId === messageId)
      )
        void this.base
          .clearUnreadLocal(
            { kind: "message", channelId: scope.channelId, messageId },
            mark.revision,
          )
          .catch(() => {
            // The channel may not be readable yet: the next row tries again.
            if (!this.marks.has(key)) this.marks.set(key, mark);
          });
    }
  }
}

function mentionItemActivity(item: InboxItem): MentionActivityItem {
  return Object.freeze({
    channelId: item.channelId,
    messageId: item.latestMessageId,
    authorId: item.authorId,
    workflowOwnerId: item.workflowOwnerId,
    createdAt: item.createdAt,
    preview: item.preview,
    previewMentions: item.previewMentions,
  });
}

function isReplyInThread(
  id: string,
  rootId: string,
  event: EventLookup,
): boolean {
  const found = event(id);
  return found ? threadReference(found)?.rootId === rootId : id !== rootId;
}

function inboxMentionActivity(
  item: InboxItem,
  rootId: string,
  row: ActivityRow | undefined,
  mentions: MentionState | undefined,
  event: EventLookup,
  projection?: MessageProjectionLookup,
): MentionActivityItem | undefined {
  const mention = item.mention;
  if (!mention) return;
  const namedIds = mentions?.ids.size
    ? mention.messageIds.filter(
        (id) => mentions.ids.has(id) && isReplyInThread(id, rootId, event),
      )
    : [];
  // Never compare author-supplied `created_at` against relay arrival `readAt`:
  // use only local unread state or exact relay message IDs / unread-from-start.
  const unread =
    mention.unreadCount > 0 ||
    namedIds.length > 0 ||
    (row?.preview?.id !== undefined &&
      mention.messageIds.includes(row.preview.id)) ||
    (row?.unreadFrom !== undefined &&
      mention.messageIds.includes(row.unreadFrom)) ||
    (!!row && row.readAt === undefined && !row.readThrough);
  if (!unread) return;
  if (
    mention.unreadCount === 0 &&
    namedIds.length > 0 &&
    !namedIds.includes(mention.latestMessageId)
  ) {
    const targetId = namedIds[namedIds.length - 1] as string;
    const shown = projection?.(mention.channelId, targetId);
    return Object.freeze({
      channelId: mention.channelId,
      messageId: targetId,
      authorId: shown?.authorId ?? mention.authorId,
      workflowOwnerId: shown ? shown.workflowOwnerId : mention.workflowOwnerId,
      createdAt: shown?.createdAt ?? mention.createdAt,
      preview: shown?.preview ?? mention.preview,
      previewMentions: shown?.previewMentions ?? mention.previewMentions,
    });
  }
  return mentionItemActivity(mention);
}

/** Projects a locally-read thread Inbox item that the relay still lists unread
 * (or that is locally marked on a relay-muted row) into a channel activity row,
 * so hover previews and unread-thread lookups agree with Activity and the dot. */
function inboxThreadActivity(
  item: InboxItem,
  rootId: string,
  row: ActivityRow | undefined,
  mentions: MentionState | undefined,
  event: EventLookup,
  projection?: MessageProjectionLookup,
): ThreadActivityItem {
  const mention = inboxMentionActivity(
    item,
    rootId,
    row,
    mentions,
    event,
    projection,
  );
  const participating =
    !item.unfollowed &&
    (!item.mentioned ||
      (item.messages ?? []).some((message) => !message.mentioned));
  const mentionOnly = !!mention && !unreadOnRelay(row) && !item.manual;
  return Object.freeze({
    channelId: item.channelId,
    rootId,
    latestMessageId: mentionOnly ? mention.messageId : item.latestMessageId,
    authorId: mentionOnly ? mention.authorId : item.authorId,
    workflowOwnerId: mentionOnly
      ? mention.workflowOwnerId
      : item.workflowOwnerId,
    createdAt: mentionOnly ? mention.createdAt : item.createdAt,
    preview: mentionOnly ? mention.preview : item.preview,
    previewMentions: mentionOnly
      ? mention.previewMentions
      : item.previewMentions,
    unreadCount: Math.max(item.unreadCount, 1),
    relayOnly: true as const,
    ...(participating ? { participating: true as const } : {}),
    ...(mention ? { mention } : {}),
  });
}

/** Projects a DM thread row that the relay lists unread when local NIP-RS
 * already considers it read; DMs group into one channel-level Inbox item, so
 * the thread preview comes from retained message evidence instead. */
function dmThreadActivity(
  channelId: string,
  row: ActivityRow,
  viewer: string,
  event: EventLookup,
  projection?: MessageProjectionLookup,
  dmThreadReply?: ActivityUnreadOptions["dmThreadReply"],
): ThreadActivityItem | undefined {
  const eligible = (messageId: string | undefined) => {
    if (!messageId || !projection) return;
    const found = event(messageId);
    if (found && (agentAudience(found) || found.pubkey === viewer)) return;
    const shown = projection(channelId, messageId);
    if (!shown || shown.rootId !== row.id || shown.authorId === viewer) return;
    return shown;
  };
  const previewEvent = row.preview ? event(row.preview.id) : undefined;
  const selfPreview =
    row.preview?.pubkey === viewer || previewEvent?.pubkey === viewer;
  const shown = selfPreview
    ? (eligible(row.unreadFrom) ?? dmThreadReply?.(channelId, row.id))
    : eligible(row.preview?.id);
  if (!shown) return;
  return Object.freeze({
    channelId,
    rootId: row.id,
    latestMessageId: shown.previewMessageId,
    authorId: shown.authorId,
    workflowOwnerId: shown.workflowOwnerId,
    createdAt: shown.createdAt,
    preview: shown.preview,
    previewMentions: shown.previewMentions,
    unreadCount: 1,
    participating: true as const,
    relayOnly: true as const,
  });
}

/** Row state from the relay once it has loaded, `base` before then and for
 * any target the relay does not list. Snapshots keep their identity until
 * something they read changes. */
function rowViews(
  base: UnreadCapability,
  rows: RelayRows,
  store: ActivityStore,
  viewer: string,
  event: EventLookup,
  eventSeq: EventSeqLookup | undefined,
  eventsRevision: (() => number) | undefined,
  seen: SeenRows,
  isClearedMention: (id: string) => boolean,
  hasPendingThrough: () => boolean,
  clearedRevisionOf: () => number,
  projection?: MessageProjectionLookup,
  dmThreadReply?: ActivityUnreadOptions["dmThreadReply"],
  subscribeInboxProjection?: ActivityUnreadOptions["subscribeInboxProjection"],
  channelRevision?: ActivityUnreadOptions["channelRevision"],
  subscribeChannelChanges?: ActivityUnreadOptions["subscribeChannelChanges"],
  isDm?: ActivityUnreadOptions["isDm"],
  quietAgents?: ActivityUnreadOptions["quietAgents"],
) {
  const syncView = memo(
    (
      local: ReturnType<UnreadCapability["sync"]>,
      status: ActivityState["status"],
    ) =>
      Object.freeze({
        ...local,
        status:
          local.status === "error"
            ? ("error" as const)
            : status === "stale"
              ? ("stale" as const)
              : ("reconciled" as const),
        completeness: "snapshot" as const,
      }),
  );
  const isMarked = (channelId: string, messageId: string) =>
    !!base.attention(channelId, messageId).marked;
  const isDmChannel = (channelId: string, index: RowIndex) =>
    isDm ? isDm(channelId) : index.conversation.get(channelId)?.kind === "dm";
  const channelView = memo(
    (snapshot: UnreadSnapshot, row: ActivityRow, seen: boolean) =>
      channelSnapshot(snapshot, row, seen),
  );
  const threadView = memo((snapshot: UnreadSnapshot, row: ActivityRow) =>
    threadSnapshot(snapshot, row),
  );
  const messageView = memo((snapshot: UnreadSnapshot) =>
    messageSnapshot(snapshot),
  );
  // A retained preview can change classification without changing either
  // the locally counted items or the relay rows.
  const listeners = new Set<() => void>();
  const activityListeners = new Map<string, Set<() => void>>();
  let stopActivityInbox: (() => void) | undefined;
  let stopActivityChanges: (() => void) | undefined;
  let quietRevision = 0;
  const buildMentions = memo(
    (
      raw: readonly string[] | undefined,
      after: number | undefined,
      coveredSeq: number | undefined,
      readAt: number | undefined,
      _cleared: number,
      _events: number,
    ): MentionState | undefined => {
      if (!raw) return;
      const ids = new Set<string>();
      for (const id of raw) if (!isClearedMention(id)) ids.add(id);
      return Object.freeze({
        ids,
        mentionsAfter: after,
        mentionsCoveredSeq: coveredSeq,
        mentionsReadAt: readAt,
      });
    },
  );
  const mentionState = () => {
    const state = store.snapshot();
    return buildMentions(
      "mentions",
      state.mentions,
      state.mentionsAfter,
      state.mentionsCoveredSeq,
      state.mentionsReadAt,
      clearedRevisionOf(),
      hasPendingThrough() ? (eventsRevision?.() ?? 0) : 0,
    );
  };
  const quiet = (row: ActivityRow) =>
    !row.unreadFrom && !!quietAgents?.suppress(row);
  const mentionChannels = memo(
    (mentions: MentionState | undefined, _revision: number) => {
      const channels = new Set<string>();
      if (mentions)
        for (const id of mentions.ids) {
          const found = event(id);
          const channelId = found && channelOf(found);
          if (channelId) channels.add(channelId);
        }
      return channels;
    },
  );
  const hasUnreadChannelMention = (
    channelId: string,
    mentions = mentionState(),
  ) =>
    !!mentions?.ids.size &&
    mentionChannels("channels", mentions, eventsRevision?.() ?? 0).has(
      channelId,
    );
  const hasPromotableThread = (
    channelId: string,
    index = rows.index(),
    mentions = mentionState(),
  ) =>
    rows.loaded() &&
    (!!index.threads
      .get(channelId)
      ?.some((row) => (unreadOnRelay(row) && !quiet(row)) || row.muted) ||
      hasUnreadChannelMention(channelId, mentions));
  const hasUnreadDmThread = (channelId: string, index = rows.index()) =>
    rows.loaded() &&
    isDmChannel(channelId, index) &&
    !!index.threads
      .get(channelId)
      ?.some((row) => unreadOnRelay(row) && !quiet(row));
  const notifyActivity = (channelId: string) => {
    for (const listener of [...(activityListeners.get(channelId) ?? [])])
      listener();
  };
  quietAgents?.onChange(() => {
    quietRevision++;
    for (const listener of [...listeners]) listener();
    if (!rows.loaded()) return;
    const index = rows.index();
    for (const channelId of [...activityListeners.keys()])
      if (index.threads.get(channelId)?.some(unreadOnRelay))
        notifyActivity(channelId);
  });
  const inboxView = memo(
    (
      inbox: InboxSnapshot,
      index: RowIndex,
      mentions: MentionState | undefined,
      _quietRevision: number,
    ) => {
      const ctx: RelayContext = { base, index, mentions, event, eventSeq };
      return Object.freeze({
        ...inbox,
        items: inbox.items.map((item) =>
          relayUnread(
            ctx,
            relayRead(ctx, item, isMarked, projection),
            quiet,
            projection,
          ),
        ),
      });
    },
  );
  const rowUnread = (row: ActivityRow) =>
    unreadOnRelay(row) && !rowSeen(row, seen);
  // `inbox` is a new object whenever what rows have seen changes.
  const rowInboxView = memo(
    (
      inbox: InboxSnapshot,
      index: RowIndex,
      mentions: MentionState | undefined,
      _quietRevision: number,
    ) => {
      const ctx: RelayContext = { base, index, mentions, event, eventSeq };
      return Object.freeze({
        ...inbox,
        items: inbox.items.map((item) =>
          relayUnread(
            ctx,
            relayRead(ctx, item, isMarked, projection),
            quiet,
            projection,
            rowUnread,
            seen,
          ),
        ),
      });
    },
  );
  // Keep per-channel Inbox slices stable across unrelated channel updates so
  // `activityView`'s memo preserves snapshot identity without deep compares.
  let lastInbox: InboxSnapshot | undefined;
  const channelInbox = new Map<string, readonly InboxItem[]>();
  const inboxItemsFor = (inbox: InboxSnapshot, channelId: string) => {
    if (inbox !== lastInbox) {
      lastInbox = inbox;
      const grouped = new Map<string, InboxItem[]>();
      for (const item of inbox.items) {
        const list = grouped.get(item.channelId);
        if (list) list.push(item);
        else grouped.set(item.channelId, [item]);
      }
      for (const [id, next] of grouped) {
        const previous = channelInbox.get(id);
        if (
          !previous ||
          previous.length !== next.length ||
          previous.some((item, i) => item !== next[i])
        )
          channelInbox.set(id, next);
      }
      for (const id of channelInbox.keys())
        if (!grouped.has(id)) channelInbox.delete(id);
    }
    return channelInbox.get(channelId);
  };
  const activityView = memo(
    (
      activity: ThreadActivitySnapshot,
      index: RowIndex,
      mentions: MentionState | undefined,
      channelItems: readonly InboxItem[] | undefined,
      dm: boolean,
      _dmRevision: number,
      _quietRevision: number,
    ) => {
      if (activity.items === null) return activity;
      const ctx: RelayContext = { base, index, mentions, event, eventSeq };
      const parentByRoot = new Map<string, InboxItem>();
      if (channelItems)
        for (const item of channelItems)
          if (item.target.kind === "thread")
            parentByRoot.set(item.target.rootId, item);
      const kept = activity.items.filter((item) => {
        if (item.marked) return true;
        const row = index.thread.get(
          threadKey(activity.channelId, item.rootId),
        );
        if (readOnRelay(row)) return false;
        if (!row?.muted) return true;
        const parent = parentByRoot.get(item.rootId);
        return !parent || !itemReadOnRelay(ctx, parent, false);
      });
      const promoted: ThreadActivityItem[] = [];
      const present = new Set(kept.map((item) => item.rootId));
      const baseMentions = activity.mentions ?? [];
      const keptMentions = baseMentions.filter(
        (mention) =>
          !mentionReadOnRelay(ctx, activity.channelId, {
            id: mention.messageId,
            createdAt: mention.createdAt,
          }) || isMarked(activity.channelId, mention.messageId),
      );
      const promotedMentions: MentionActivityItem[] = [];
      const presentMentions = new Set(
        keptMentions.map((item) => item.messageId),
      );
      const mentionedRoots = keptMentions.length
        ? new Set(keptMentions.map((item) => item.messageId))
        : undefined;
      if (channelItems) {
        for (const item of channelItems) {
          if (item.target.kind === "channel" || item.timeline) continue;
          const rootId =
            item.target.kind === "thread" ? item.target.rootId : item.rootId;
          if (!rootId) {
            if (
              item.mentioned &&
              !presentMentions.has(item.latestMessageId) &&
              mentionUnreadOnRelay(
                ctx,
                activity.channelId,
                item.latestMessageId,
              )
            ) {
              presentMentions.add(item.latestMessageId);
              promotedMentions.push(mentionItemActivity(item));
            }
            continue;
          }
          // A top-level mention on the thread's root belongs in channel
          // `mentions` (not `items`) so checking it reads the top-level message.
          if (
            item.mention &&
            !presentMentions.has(rootId) &&
            item.mention.messageIds.includes(rootId) &&
            !isReplyInThread(rootId, rootId, event) &&
            mentionUnreadOnRelay(ctx, activity.channelId, rootId)
          ) {
            const shown = projection?.(activity.channelId, rootId);
            presentMentions.add(rootId);
            promotedMentions.push(
              shown
                ? Object.freeze({
                    channelId: activity.channelId,
                    messageId: rootId,
                    authorId: shown.authorId,
                    workflowOwnerId: shown.workflowOwnerId,
                    createdAt: shown.createdAt,
                    preview: shown.preview,
                    previewMentions: shown.previewMentions,
                  })
                : mentionItemActivity({
                    ...item.mention,
                    latestMessageId: rootId,
                  }),
            );
          }
          if (present.has(rootId)) continue;
          const row = index.thread.get(threadKey(activity.channelId, rootId));
          const hasUnreadMention = !!item.mention?.messages.some(
            (message) =>
              isReplyInThread(message.id, rootId, event) &&
              mentionUnreadOnRelay(ctx, activity.channelId, message.id, rootId),
          );
          const promote =
            itemUnreadOnRelay(item, index, quiet, unreadOnRelay) ||
            hasUnreadMention ||
            (item.manual && !!row?.muted && !mentionedRoots?.has(rootId));
          if (!promote) continue;
          present.add(rootId);
          promoted.push(
            inboxThreadActivity(item, rootId, row, mentions, event, projection),
          );
        }
      }
      if (dm) {
        for (const row of index.threads.get(activity.channelId) ?? []) {
          if (!unreadOnRelay(row) || quiet(row) || present.has(row.id))
            continue;
          const item = dmThreadActivity(
            activity.channelId,
            row,
            viewer,
            event,
            projection,
            dmThreadReply,
          );
          if (!item) continue;
          present.add(row.id);
          promoted.push(item);
        }
      }
      const itemsChanged =
        promoted.length > 0 || kept.length !== activity.items.length;
      const mentionsChanged =
        promotedMentions.length > 0 ||
        keptMentions.length !== baseMentions.length;
      if (!itemsChanged && !mentionsChanged) return activity;
      return Object.freeze({
        ...activity,
        ...(itemsChanged
          ? {
              items: Object.freeze(
                promoted.length
                  ? [...kept, ...promoted].sort(
                      (a, b) =>
                        (b.createdAt ?? 0) - (a.createdAt ?? 0) ||
                        (a.latestMessageId ?? "").localeCompare(
                          b.latestMessageId ?? "",
                        ),
                    )
                  : kept,
              ),
            }
          : {}),
        ...(mentionsChanged
          ? {
              mentions: Object.freeze(
                promotedMentions.length
                  ? [...keptMentions, ...promotedMentions].sort(
                      (a, b) =>
                        b.createdAt - a.createdAt ||
                        a.messageId.localeCompare(b.messageId),
                    )
                  : keptMentions,
              ),
            }
          : {}),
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
  const withQuiet = (stop: () => void, listener: () => void) => {
    const notify = () => listener();
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
      stop();
    };
  };
  return {
    sync() {
      const local = base.sync();
      return rows.loaded()
        ? syncView("sync", local, store.snapshot().status)
        : local;
    },
    subscribeSync: (listener: () => void) =>
      both(base.subscribeSync(listener), listener),
    snapshot(target: ReadTarget) {
      const snapshot = base.snapshot(target);
      if (!rows.loaded()) return snapshot;
      if (target.kind === "channel") {
        const row = rows.row(target);
        if (!row) return snapshot;
        // A new reply in a thread not loaded here has no Activity item yet.
        const unseen = (thread: ActivityRow) =>
          rowUnread(thread) && !quiet(thread);
        const quieted =
          row.unread &&
          rowSeen(row, seen) &&
          !rows.index().threads.get(target.channelId)?.some(unseen);
        return channelView(target.channelId, snapshot, row, quieted);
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
        ? readOnRelay(index.thread.get(threadKey(target.channelId, replyRoot)))
        : readOnRelay(index.conversation.get(target.channelId)) ||
          readOnRelay(
            index.thread.get(threadKey(target.channelId, target.messageId)),
          );
      return read
        ? messageView(`${target.channelId}/${target.messageId}`, snapshot)
        : snapshot;
    },
    subscribe(target: ReadTarget, listener: () => void) {
      const stop = both(base.subscribe(target, listener), listener);
      if (target.kind !== "channel") return stop;
      const stopSeen = seen.subscribe(listener, target.channelId);
      return () => {
        stop();
        stopSeen();
      };
    },
    inbox() {
      const inbox = base.inbox();
      return rows.loaded()
        ? inboxView("inbox", inbox, rows.index(), mentionState(), quietRevision)
        : inbox;
    },
    subscribeInbox: (listener: () => void) =>
      withQuiet(both(base.subscribeInbox(listener), listener), listener),
    rowInbox() {
      const inbox = base.rowInbox();
      return rows.loaded()
        ? rowInboxView(
            "inbox",
            inbox,
            rows.index(),
            mentionState(),
            quietRevision,
          )
        : inbox;
    },
    subscribeRowInbox: (listener: () => void) =>
      withQuiet(both(base.subscribeRowInbox(listener), listener), listener),
    activity(channelId: string) {
      const activity = base.activity(channelId);
      if (!rows.loaded() || activity.items === null) return activity;
      const index = rows.index();
      const mentions = mentionState();
      const dm = isDmChannel(channelId, index);
      const channelItems =
        !dm && hasPromotableThread(channelId, index, mentions)
          ? inboxItemsFor(base.inbox(), channelId)
          : undefined;
      const dmRevision =
        dm && hasUnreadDmThread(channelId, index)
          ? (channelRevision?.(channelId) ?? 0)
          : 0;
      return activityView(
        channelId,
        activity,
        index,
        mentions,
        channelItems,
        dm,
        dmRevision,
        quietRevision,
      );
    },
    subscribeActivity(channelId: string, listener: () => void) {
      const notify = () => listener();
      let set = activityListeners.get(channelId);
      if (!set) {
        set = new Set();
        activityListeners.set(channelId, set);
      }
      set.add(notify);
      if (!stopActivityInbox) {
        const subscribe = subscribeInboxProjection ?? base.subscribeInbox;
        stopActivityInbox = subscribe(() => {
          if (!rows.loaded()) return;
          const index = rows.index();
          const mentions = mentionState();
          for (const id of [...activityListeners.keys()])
            if (
              !isDmChannel(id, index) &&
              hasPromotableThread(id, index, mentions)
            )
              notifyActivity(id);
        });
      }
      if (!stopActivityChanges && subscribeChannelChanges) {
        stopActivityChanges = subscribeChannelChanges((channelIds) => {
          if (!rows.loaded()) return;
          const index = rows.index();
          for (const id of [...activityListeners.keys()]) {
            if (channelIds && !channelIds.has(id)) continue;
            if (hasUnreadDmThread(id, index)) notifyActivity(id);
          }
        });
      }
      const stop = both(base.subscribeActivity(channelId, listener), listener);
      return () => {
        set.delete(notify);
        if (!set.size) activityListeners.delete(channelId);
        if (!activityListeners.size) {
          stopActivityInbox?.();
          stopActivityInbox = undefined;
          stopActivityChanges?.();
          stopActivityChanges = undefined;
        }
        stop();
      };
    },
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
  captureRead: (
    wholeRow: boolean,
    targets?: readonly ActivityTarget[],
  ) => ReadCapture,
  tagsYou: (id: string) => boolean,
  connection: () => unknown,
  marks: MessageMarks,
) {
  type Mark = Extract<ReadIntent, { type: "mark_read" | "mark_through" }>;
  // Retain the exact intent so a partial response only covers the mark it applied.
  type History = {
    connection: unknown;
    marks: Map<string, Mark>;
    /** The catch-ups sent since a new message for people was shown, and what
     * their reader was shown. An older one may be applied while a newer one
     * is pending. */
    caughtUp?: { marks: Mark[]; shown: ReadonlySet<string> } | undefined;
  };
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
    const current = prior && prior.connection === now ? prior : undefined;
    const marks = current?.marks ?? new Map<string, Mark>();
    let caughtUp = current?.caughtUp;
    const scope = readTarget(target);
    const read = rows.listsRead(scope);
    const row = shown && rows.row(scope);
    const preview = row?.preview?.id;
    // A row marked unread, or a new message for people, needs a new catch-up.
    if (
      row?.unread ||
      (shown &&
        ![...shown].every(
          (id) => caughtUp?.shown.has(id) || intents.forAgents(id),
        ))
    )
      caughtUp = undefined;
    // The relay applied a catch-up past every message for people shown here,
    // so one for agents only has nothing left to read.
    const covered = read && caughtUp?.marks.some((mark) => store.applied(mark));
    const fresh: Mark[] = [];
    for (const [index, messageId] of ids.entries()) {
      const previous = marks.get(messageId);
      if (previous && read) continue;
      if (covered && intents.forAgents(messageId)) continue;
      // The first anchor is the original cutoff. A delayed unseen preview
      // can keep the row unread even after an extra anchor was applied.
      if (
        previous &&
        shown &&
        index > 0 &&
        (!row?.unread ||
          (preview && !shown.has(preview) && store.applied(previous)))
      )
        continue;
      fresh.push({ type, target, messageId });
    }
    if (!fresh.length) return fresh;
    const first = fresh[0];
    if (shown && first && first.messageId === ids[0])
      caughtUp = {
        marks: [...(caughtUp?.marks ?? []), first].slice(-SENT_IDS),
        shown: caughtUp?.shown ?? new Set(shown),
      };
    for (const mark of fresh) {
      marks.set(mark.messageId, mark);
      if (marks.size > SENT_IDS)
        marks.delete(marks.keys().next().value as string);
    }
    sent.delete(key);
    sent.set(key, { connection: now, marks, caughtUp });
    if (sent.size > SENT_ROWS) sent.delete(sent.keys().next().value as string);
    return fresh;
  };
  return (
    channelId: string,
    rootId?: string,
    visit?: object,
  ): ReadingHandle => {
    const handle = base.reading(channelId, rootId, visit);
    const stay = visit ?? handle;
    marks.visit(stay, channelId);
    // Every message this lease was shown.
    const shown = new Set<string>();
    return Object.freeze({
      view(ids, viewing) {
        for (const id of ids) shown.add(id);
        handle.view(ids, viewing);
      },
      dispose() {
        if (!visit) marks.leave(stay);
        handle.dispose();
      },
      // Only what the lease read goes to the relay: a dwell a newer Mark as
      // unread invalidated must not clear it on every device.
      async observe(messageIds: readonly string[]) {
        // A mention's own scope may not be the open one it was marked in.
        const open = activityTarget(
          rootId
            ? { kind: "thread", channelId, rootId }
            : { kind: "channel", channelId },
        );
        const held = (id: string) =>
          marks.holds(open, stay) ||
          intents
            .messages([id])
            .some(({ target }) => marks.holds(target, stay));
        const read = (await handle.observe(messageIds)) ?? [];
        // One check per row, so a batch keeps every message it sends.
        const scopes = new Map<
          string,
          { target: ActivityTarget; ids: string[] }
        >();
        for (const { target, messageId } of intents.messages(
          read.filter((id) => tagsYou(id) && !held(id)),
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
        const root = replyRoot ?? rootId;
        const target: ReadTarget = root
          ? { kind: "thread", channelId, rootId: root }
          : { kind: "channel", channelId };
        const captured = captureRead(false, [activityTarget(target)]);
        const preview = capturePreview(rows.row(target));
        const read = (await handle.catchUp(messageId, replyRoot)) ?? false;
        if (!read) return false;
        if (marks.holds(activityTarget(target), stay)) return true;
        const sent = unsent(
          "mark_through",
          activityTarget(target),
          intents.catchUpAnchors(target, messageId, shown),
          shown,
        );
        send(sent, new Map(sent.map((intent) => [intent, preview])), captured);
        return true;
      },
    });
  };
}

/** Prefix and single-message reads: saved locally first, then sent. */
function readMarks(
  base: UnreadCapability,
  relayRows: RelayRows,
  intents: ActivityIntents,
  send: Send,
  captureRead: (
    wholeRow: boolean,
    targets?: readonly ActivityTarget[],
  ) => ReadCapture,
  marks: MessageMarks,
) {
  const captured = base.markCapturedMessagesRead?.bind(base);
  type Steps = Parameters<UnreadCapability["markReadThrough"]>[0];
  const messagesOf = (steps: Steps) =>
    steps.flatMap(({ target }) =>
      target.kind === "message" ? [target.messageId] : [],
    );
  const place = (intent: ReadIntent) =>
    `${scopeKeyOf(intent.target)}:${"messageId" in intent && intent.messageId}`;
  /** The rows `step` reads. Worked out before it is saved, so a message that
   * arrives meanwhile is not read unseen. */
  const rowsOf = ({ target, messageId, wholeItem }: Steps[number]) =>
    target.kind === "message"
      ? []
      : intents.through(target, messageId, wholeItem);
  /** Call before saving `steps`, and the result with how many were saved.
   * `rows` is what each step reads; `action` is that of every step of the
   * click, when each is saved on its own. */
  const track = (
    steps: Steps,
    rows = steps.map(rowsOf),
    action?: readonly ReadIntent[],
  ) => {
    const read = marks.track(messagesOf(steps));
    const planned = rows.flat();
    const rowPreviews = captureRowPreviews(relayRows, planned);
    const readCapture = captureRead(
      false,
      planned.map((intent) => intent.target),
    );
    return (saved = steps.length) => {
      const sent = rows.slice(0, saved).flat();
      const through = new Set((action ?? sent).map(place));
      send(
        [
          ...sent,
          // This action already reads the row through the same message.
          ...read(messagesOf(steps.slice(0, saved))).filter(
            (intent) =>
              intent.type !== "mark_through" || !through.has(place(intent)),
          ),
        ],
        rowPreviews,
        readCapture,
      );
    };
  };
  const prepareTimelineRead = (
    channelId: string,
    messageIds: readonly string[],
  ) => {
    const sent = intents.timeline(channelId, messageIds);
    const rowPreviews = captureRowPreviews(relayRows, sent);
    const readCapture = captureRead(false, [{ channelId }]);
    return async () => {
      const result = await base.markTimelineRead(channelId, messageIds);
      send(sent, rowPreviews, readCapture);
      return result;
    };
  };
  return {
    async markThrough(target: ReadTarget, messageId: string) {
      const saved = track([{ target, messageId }]);
      const result = await base.markThrough(target, messageId);
      saved();
      return result;
    },
    async markReadThrough(steps: Steps) {
      const saved = track(steps);
      const results = await base.markReadThrough(steps);
      saved(results.length);
      return results;
    },
    prepareReadThrough(steps: Steps) {
      const runs = base.prepareReadThrough(steps);
      const rows = steps.map(rowsOf);
      return steps.slice(0, runs.length).map((step, at) => async () => {
        const saved = track([step], [rows[at] ?? []], rows.flat());
        const result = await (runs[at] as (typeof runs)[number])();
        saved();
        return result;
      });
    },
    prepareTimelineRead,
    async markTimelineRead(channelId: string, messageIds: readonly string[]) {
      return prepareTimelineRead(channelId, messageIds)();
    },
    async markMessageRead(channelId: string, messageId: string) {
      const read = marks.track([messageId], true);
      const result = await base.markMessageRead(channelId, messageId);
      send(read([messageId]));
      return result;
    },
    ...(captured && {
      async markCapturedMessagesRead(messageIds: readonly string[]) {
        const read = marks.track(messageIds);
        const result = await captured(messageIds);
        send(read(messageIds));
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
  captureRead: (
    wholeRow: boolean,
    targets?: readonly ActivityTarget[],
  ) => ReadCapture,
  markChannelsReadThrough: MarkChannelsReadThrough,
  marks: MessageMarks,
) {
  const versions = new Map<string, number>();
  const touchScope = (target: ActivityTarget) => {
    const key = scopeKeyOf(target);
    versions.set(key, (versions.get(key) ?? 0) + 1);
  };
  const plan = (all: readonly ReadIntent[]) => ({
    all,
    captured: captureRowPreviews(rows, all),
    read: captureRead(true),
  });
  const after = (
    run: () => Promise<ReadMutationResult>,
    sent: readonly ReadIntent[],
  ) => {
    const captured = captureRowPreviews(rows, sent);
    const read = captureRead(true);
    return async () => {
      for (const intent of sent) touchScope(intent.target);
      const result = await run();
      send(sent, captured, read);
      return result;
    };
  };
  const relayOnlyThread = (channelId: string, rootId: string) => {
    if (display !== "relay" || !rows.loaded() || event(rootId)) return;
    const target: ReadTarget = { kind: "thread", channelId, rootId };
    if (base.snapshot(target).coverage !== "unknown") return;
    const row = rows.row(target);
    if (!row || row.channelId !== channelId) return;
    return row;
  };
  return {
    markChannelRead: (channelId: string) =>
      after(
        () => base.markChannelRead(channelId),
        intents.channel(channelId),
      )(),
    prepareChannelRead: (channelId: string, rootId?: string) =>
      after(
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
        // Verify channel access before sending a relay-only thread read when
        // the thread root has not been loaded into local evidence yet.
        base.prepareChannelRead?.(channelId);
        const captured = captureRowPreviews(rows, sent);
        const readCapture = captureRead(true);
        return async () => {
          for (const intent of sent) touchScope(intent.target);
          await send(sent, captured, readCapture);
          return {
            operationId: `relay-thread:${channelId}:${rootId}:${Date.now()}`,
            durability: "saved" as const,
            sync: "pending" as const,
          };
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
      const sendUntouched = ({
        all,
        captured,
        read,
      }: ReturnType<typeof plan>) =>
        send(
          all.filter(
            ({ target }) =>
              (versions.get(scopeKeyOf(target)) ?? 0) ===
              (clicked.get(scopeKeyOf(target)) ?? 0),
          ),
          captured,
          read,
        );
      // A conversation the relay shows unread may have no message loaded
      // here, and other clients read its NIP-RS position: save one through
      // the newest message its swept rows preview.
      const swept = new Map<
        string,
        { at: number | undefined; roots: string[] }
      >();
      if (warm && display === "relay")
        for (const { target } of warm.all) {
          const { channelId, rootId } = target;
          const at = rows.row(
            rootId
              ? { kind: "thread", channelId, rootId }
              : { kind: "channel", channelId },
          )?.preview?.createdAt;
          const channel = swept.get(channelId) ?? { at: undefined, roots: [] };
          if (at !== undefined) channel.at = Math.max(channel.at ?? 0, at);
          if (rootId) channel.roots.push(rootId);
          swept.set(channelId, channel);
        }
      // Both reserve their place at the click, before either save runs.
      const [result, added] = await Promise.all([
        base.markAllChannelsRead(channelIds),
        swept.size ? markChannelsReadThrough(swept) : undefined,
      ]);
      // A channel marked unread since the click keeps its relay rows unread.
      if (warm)
        sendUntouched({
          all: warm.all.filter(
            ({ target }) => !added?.stale.has(target.channelId),
          ),
          captured: warm.captured,
          read: warm.read,
        });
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
      return added?.result ? [...result, added.result] : result;
    },
    async markUnreadLocal(target: ReadTarget, viewRoot?: string) {
      const unmarkable = unmarkableRelayChannel(rows, base, target);
      if (unmarkable && display === "relay" && rows.loaded())
        throw new Error("Can't mark an empty conversation as unread.");
      const { messageId } = target.kind === "message" ? target : {};
      const scope = messageId
        ? intents.unreadScope(target.channelId, messageId, viewRoot)
        : activityTarget(target);
      touchScope(scope);
      const intent: ReadIntent = {
        type: "mark_unread",
        target: scope,
        ...(messageId && { messageId }),
      };
      const done = messageId ? marks.add(messageId, intent) : undefined;
      try {
        const result = await base.markUnreadLocal(target);
        done?.(result);
        // In shadow mode (`display === "local"`), an empty chat still marks
        // locally in NIP-RS without sending an unclearable relay mark.
        if (!unmarkable) send([intent]);
        return result;
      } catch (error) {
        done?.();
        if (
          target.kind !== "thread" ||
          !relayOnlyThread(target.channelId, target.rootId)
        )
          throw error;
        base.prepareChannelRead?.(target.channelId);
        await send([{ type: "mark_unread", target: activityTarget(target) }]);
        return {
          operationId: `relay-thread-unread:${target.channelId}:${target.rootId}:${Date.now()}`,
          durability: "saved" as const,
          sync: "pending" as const,
        };
      }
    },
    async clearUnreadLocal(target: ReadTarget, revision?: number | "opened") {
      if (target.kind !== "message") touchScope(activityTarget(target));
      const sent = target.kind !== "message" ? intents.throughRow(target) : [];
      const captured = captureRowPreviews(rows, sent);
      const readCapture =
        target.kind !== "message" ? captureRead(true) : undefined;
      const read = marks.track(
        target.kind === "message" ? [target.messageId] : [],
      );
      const result = await base.clearUnreadLocal(target, revision);
      if (target.kind === "message") send(read([target.messageId]));
      else if (sent.length) send(sent, captured, readCapture);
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
  eventSeq,
  evidenceSeq,
  eventsRevision,
  projection,
  seen,
  dmThreadReply,
  subscribeInboxProjection,
  channelRevision,
  subscribeChannelChanges,
  isDm,
  quietAgents,
  display = "relay",
  connection = () => 0,
  markChannelsReadThrough,
}: ActivityUnreadOptions): UnreadCapability {
  const rows = new RelayRows(store);
  const intents = new ActivityIntents(
    rows,
    base,
    event,
    (row) =>
      display === "relay" &&
      (row.preview?.pubkey === viewer || !!quietAgents?.suppress(row)),
  );
  const clearedMentions = new Map<string, Set<ReadIntent>>();
  const pendingThrough = new Map<string, Set<PendingThrough>>();
  let clearedRevision = 0;
  const EMPTY_PREVIEWS: ReadonlyMap<string, string | undefined> = new Map();
  const captureRead = (
    wholeRow: boolean,
    targets?: readonly ActivityTarget[],
  ): ReadCapture => {
    let previews = EMPTY_PREVIEWS;
    if (!wholeRow && targets?.length) {
      const map = new Map<string, string | undefined>();
      for (const target of targets) {
        const key = scopeKeyOf(target);
        if (!map.has(key))
          map.set(key, rows.row(readTarget(target))?.preview?.id);
      }
      previews = map;
    }
    return {
      named: mentionOrder(store.snapshot().mentions),
      seq: evidenceSeq?.(),
      wholeRow,
      previews,
    };
  };
  const addClearedMention = (id: string, intent: ReadIntent) => {
    let covering = clearedMentions.get(id);
    if (!covering) {
      covering = new Set();
      clearedMentions.set(id, covering);
    }
    const before = covering.size;
    covering.add(intent);
    return covering.size > before;
  };
  const isApplied = (intent: ReadIntent) =>
    store.applied(intent) && !store.readSince(intent);
  const coveredByPending = (id: string, appliedOnly: boolean) => {
    if (!pendingThrough.size) return false;
    const found = event(id);
    const scope = messageScope(found);
    if (!scope) return false;
    const entries = pendingThrough.get(scopeKeyOf(scope));
    if (!entries) return false;
    const seq = eventSeq?.(id);
    for (const entry of entries) {
      if (appliedOnly && !isApplied(entry.intent)) continue;
      if (
        entry.beforeAt !== undefined &&
        (found === undefined || found.created_at >= entry.beforeAt)
      )
        continue;
      const index = entry.named.get(id);
      if (index !== undefined) {
        if (entry.fromIndex !== undefined && index >= entry.fromIndex)
          return true;
        if (
          entry.anchorAt !== undefined &&
          found !== undefined &&
          found.created_at <= entry.anchorAt
        )
          return true;
      }
      if (entry.seq !== undefined && seq !== undefined && seq <= entry.seq)
        return true;
    }
    return false;
  };
  const isClearedMention = (id: string) =>
    clearedMentions.has(id) || coveredByPending(id, false);
  const isAppliedClearedMention = (id: string) => {
    const covering = clearedMentions.get(id);
    if (covering) {
      for (const intent of covering) if (isApplied(intent)) return true;
    }
    return coveredByPending(id, true);
  };
  const trackClearedMentions = (
    sent: readonly ReadIntent[],
    read?: ReadCapture,
  ) => {
    if (display !== "relay") return;
    let changed = false;
    const unreadScopes = new Set<string>();
    for (const intent of sent) {
      if (intent.type === "mark_read") {
        if (addClearedMention(intent.messageId, intent)) changed = true;
      } else if (intent.type === "mark_through") {
        const key = scopeKeyOf(intent.target);
        // Only treat the anchor itself as covered in this scope when it belongs
        // to it (reading a broadcast on the channel timeline does not read its
        // thread mention), and skip held non-mentions so busy channels do not
        // accumulate plain scroll-read previews in `clearedMentions`.
        const anchorEvent = event(intent.messageId);
        const anchorScope = messageScope(anchorEvent);
        const anchorMatchesScope =
          !anchorScope || scopeKeyOf(anchorScope) === key;
        const snapshot = read ?? captureRead(false);
        const anchorMayBeMention =
          !anchorEvent ||
          tagsViewer(anchorEvent, viewer) ||
          snapshot.named.has(intent.messageId);
        if (
          anchorMatchesScope &&
          anchorMayBeMention &&
          addClearedMention(intent.messageId, intent)
        )
          changed = true;
        const previewId = read?.previews.has(key)
          ? read.previews.get(key)
          : rows.row(readTarget(intent.target))?.preview?.id;
        const coversRow =
          read?.wholeRow === true || previewId === intent.messageId;
        const namedIndex = anchorMatchesScope
          ? snapshot.named.get(intent.messageId)
          : undefined;
        const anchorAt =
          !coversRow && namedIndex === undefined && anchorMatchesScope
            ? anchorEvent?.created_at
            : undefined;
        if (
          coversRow ||
          namedIndex !== undefined ||
          (anchorAt !== undefined && snapshot.named.size > 0)
        ) {
          let entries = pendingThrough.get(key);
          if (!entries) {
            entries = new Set();
            pendingThrough.set(key, entries);
          }
          entries.add({
            intent,
            named: snapshot.named,
            fromIndex: coversRow ? 0 : namedIndex,
            seq: coversRow ? snapshot.seq : undefined,
            anchorAt,
          });
          changed = true;
        }
      } else if (intent.type === "mark_unread") {
        const key = scopeKeyOf(intent.target);
        if (!intent.messageId) {
          if (pendingThrough.delete(key)) changed = true;
          unreadScopes.add(key);
          continue;
        }
        const markId = intent.messageId;
        const markEvent = event(markId);
        const markAt = markEvent?.created_at;
        const currentNamed = mentionOrder(store.snapshot().mentions);
        const currentMarkIdx = currentNamed.get(markId);
        // Narrow pending prefix reads in this scope to strictly older mentions
        // rather than resurrecting older already-read mentions.
        const entries = pendingThrough.get(key);
        if (entries) {
          for (const entry of [...entries]) {
            const markIdx = entry.named.get(markId);
            if (entry.seq !== undefined) {
              entry.seq = undefined;
              changed = true;
            }
            if (markIdx !== undefined) {
              const nextFrom = Math.max(entry.fromIndex ?? 0, markIdx + 1);
              const bounded =
                nextFrom < entry.named.size ? nextFrom : undefined;
              if (entry.fromIndex !== bounded) {
                entry.fromIndex = bounded;
                changed = true;
              }
              if (entry.anchorAt !== undefined && markAt !== undefined) {
                const nextAnchor = Math.min(entry.anchorAt, markAt - 1);
                if (entry.anchorAt !== nextAnchor) {
                  entry.anchorAt = nextAnchor;
                  changed = true;
                }
              }
            } else if (markAt !== undefined) {
              const nextBefore =
                entry.beforeAt === undefined
                  ? markAt
                  : Math.min(entry.beforeAt, markAt);
              if (entry.beforeAt !== nextBefore) {
                entry.beforeAt = nextBefore;
                changed = true;
              }
            } else {
              entries.delete(entry);
              changed = true;
              continue;
            }
            if (
              entry.fromIndex === undefined &&
              entry.seq === undefined &&
              entry.anchorAt === undefined
            ) {
              entries.delete(entry);
              changed = true;
            }
          }
          if (!entries.size) {
            pendingThrough.delete(key);
            changed = true;
          }
        }
        // Unclear `markId` and any newer individually cleared mentions in this
        // scope, matching the relay's "unread from message onward" semantics.
        if (clearedMentions.delete(markId)) changed = true;
        for (const id of [...clearedMentions.keys()]) {
          const found = event(id);
          const scope = messageScope(found);
          if (!scope || scopeKeyOf(scope) !== key) continue;
          const idIdx = currentNamed.get(id);
          const atOrNewer =
            currentMarkIdx !== undefined && idIdx !== undefined
              ? idIdx <= currentMarkIdx
              : markAt !== undefined && found !== undefined
                ? found.created_at >= markAt
                : markAt === undefined && currentMarkIdx === undefined;
          if (atOrNewer && clearedMentions.delete(id)) changed = true;
        }
      }
    }
    if (unreadScopes.size) {
      for (const id of [...clearedMentions.keys()]) {
        const scope = messageScope(event(id));
        if (scope && unreadScopes.has(scopeKeyOf(scope))) {
          clearedMentions.delete(id);
          changed = true;
        }
      }
    }
    if (changed) clearedRevision++;
  };
  const pruneClearedMentions = () => {
    if (!clearedMentions.size && !pendingThrough.size) return;
    const queued = store.queuedIntents();
    const settled = (intent: ReadIntent) =>
      store.readSince(intent) ||
      (!queued.has(intent) && !store.applied(intent));
    let changed = false;
    for (const [id, covering] of [...clearedMentions]) {
      let keptApplied: ReadIntent | undefined;
      for (const intent of [...covering]) {
        if (settled(intent)) covering.delete(intent);
        else if (!queued.has(intent)) {
          // Bound applied state to one entry per exact ID while keeping
          // unresolved queued intents independent.
          if (keptApplied) covering.delete(keptApplied);
          keptApplied = intent;
        }
      }
      if (!covering.size) {
        clearedMentions.delete(id);
        changed = true;
      }
    }
    for (const [key, entries] of [...pendingThrough]) {
      // Bound applied state per scope (one per distinct `named` snapshot, keeping
      // widest `fromIndex` / greatest `seq` / latest `anchorAt`) while keeping
      // queued writes independent.
      let keptAppliedWhole: PendingThrough | undefined;
      let keptAppliedPartial: PendingThrough | undefined;
      let keptAppliedAnchor: PendingThrough | undefined;
      for (const entry of [...entries]) {
        if (settled(entry.intent)) {
          entries.delete(entry);
          continue;
        }
        if (queued.has(entry.intent) || entry.beforeAt !== undefined) continue;
        if (entry.fromIndex === 0) {
          if (keptAppliedWhole && keptAppliedWhole.named === entry.named) {
            if ((keptAppliedWhole.seq ?? -1) <= (entry.seq ?? -1)) {
              entries.delete(keptAppliedWhole);
              keptAppliedWhole = entry;
            } else {
              entries.delete(entry);
            }
          } else {
            keptAppliedWhole = entry;
          }
        } else if (entry.fromIndex !== undefined) {
          if (keptAppliedPartial && keptAppliedPartial.named === entry.named) {
            if ((keptAppliedPartial.fromIndex as number) >= entry.fromIndex) {
              entries.delete(keptAppliedPartial);
              keptAppliedPartial = entry;
            } else {
              entries.delete(entry);
            }
          } else {
            keptAppliedPartial = entry;
          }
        } else if (
          keptAppliedAnchor &&
          keptAppliedAnchor.named === entry.named
        ) {
          if ((keptAppliedAnchor.anchorAt ?? -1) <= (entry.anchorAt ?? -1)) {
            entries.delete(keptAppliedAnchor);
            keptAppliedAnchor = entry;
          } else {
            entries.delete(entry);
          }
        } else {
          keptAppliedAnchor = entry;
        }
      }
      if (!entries.size) {
        pendingThrough.delete(key);
        changed = true;
      }
    }
    if (changed) clearedRevision++;
  };
  if (display === "relay")
    store.setPersistedMentionFilter?.((mentions) =>
      mentions.filter((id) => !isAppliedClearedMention(id)),
    );
  const send: Send = (sent, captured, read) => {
    if (!sent.length) return Promise.resolve();
    trackClearedMentions(sent, read);
    return store.send(sent, captured).catch(() => {});
  };
  const marks = new MessageMarks(base, rows, store, intents, display);
  if (display === "relay")
    void store.whenHydrated().then(() => marks.restore());
  store.subscribe(() => {
    marks.settle();
    pruneClearedMentions();
  });
  const tagsYou = (id: string) => {
    const found = event(id);
    return !!found && tagsViewer(found, viewer);
  };
  return Object.freeze<UnreadCapability>({
    ...base,
    ...(display === "relay"
      ? rowViews(
          base,
          rows,
          store,
          viewer,
          event,
          eventSeq,
          eventsRevision,
          seen,
          isClearedMention,
          () => pendingThrough.size > 0,
          () => clearedRevision,
          projection,
          dmThreadReply,
          subscribeInboxProjection,
          channelRevision,
          subscribeChannelChanges,
          isDm,
          quietAgents,
        )
      : {}),
    reading: relayReading(
      store,
      base,
      rows,
      intents,
      send,
      captureRead,
      tagsYou,
      connection,
      marks,
    ),
    present(channelId, rootId, visit) {
      base.present(channelId, rootId, visit);
      marks.visit(visit, channelId);
    },
    leave(visit) {
      marks.leave(visit);
      base.leave(visit);
    },
    ...readMarks(base, rows, intents, send, captureRead, marks),
    ...rowMarks(
      base,
      rows,
      store,
      event,
      display,
      intents,
      send,
      captureRead,
      markChannelsReadThrough,
      marks,
    ),
  });
}
