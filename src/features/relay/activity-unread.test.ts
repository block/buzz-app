import { afterEach, expect, test, vi } from "vitest";
import type { ReadIntent } from "./activity-api";
import { createActivityUnread, liveMessage } from "./activity-unread";
import {
  applied,
  CHANNEL,
  conversationRow,
  createTestStore,
  disposeStores,
  DM,
  hex,
  memoryStorage,
  nothingSeen,
  scriptedRelay,
  threadRow,
  totals,
} from "./activity-relay-fixture";
import type { RelayEvent } from "./events";
import { hasUnread, type InboxItem, type InboxSnapshot } from "./inbox";
import { keypair, message, signed } from "./testing";
import {
  rowUnread,
  type UnreadCapability,
  type UnreadSnapshot,
} from "./unread";

afterEach(() => {
  disposeStores();
  vi.useRealTimers();
});

const me = keypair();
const peer = keypair();
const ROOT_A = hex("1");
const ROOT_B = hex("2");

const inboxItem = (channelId: string, rootId?: string) =>
  ({
    id: rootId ?? channelId,
    channelId,
    target: rootId
      ? { kind: "thread", channelId, rootId }
      : { kind: "channel", channelId },
    messageIds: [hex("e")],
    messages: [],
    unreadCount: 1,
    manual: false,
  }) as unknown as InboxItem;

/** The Inbox items Activity counts as unread. */
const unreadIds = (unread: UnreadCapability) =>
  unread
    .inbox()
    .items.filter(hasUnread)
    .map((item) => item.id);

/** NIP-RS with one unread channel, two threads and an Inbox of three. */
/** These sessions have no read state to save positions in. */
const noBatch = async () => ({ stale: new Set<string>() });
function nipRs() {
  const inbox: InboxSnapshot = {
    status: "ready",
    freshness: "observed",
    items: [inboxItem(CHANNEL), inboxItem(CHANNEL, ROOT_A), inboxItem(DM)],
  };
  const snapshots = new Map<string, UnreadSnapshot>();
  const ok = async () => ({
    operationId: "op",
    durability: "saved",
    sync: "pending",
  });
  return {
    inbox: () => inbox,
    subscribeInbox: () => () => {},
    snapshot: (target: { channelId: string }) => {
      let snapshot = snapshots.get(target.channelId);
      if (!snapshot) {
        snapshot = {
          target: { kind: "channel", channelId: target.channelId },
          observedCount: 3,
          attentionCount: 1,
          coverage: "observed",
          freshness: "observed",
          manual: "none",
          latestMessage: { id: hex("f"), createdAt: 9 },
        };
        snapshots.set(target.channelId, snapshot);
      }
      return snapshot;
    },
    subscribe: () => () => {},
    attention: () => ({ unread: false }),
    activity: (channelId: string) => ({
      channelId,
      coverage: "observed",
      freshness: "observed",
      items: [ROOT_A, ROOT_B].map((rootId) => ({
        channelId,
        rootId,
        unreadCount: 1,
      })),
    }),
    subscribeActivity: () => () => {},
    reading: () => ({
      view() {},
      observe: async (ids: readonly string[]) => ids,
      catchUp: async () => true,
      dispose() {},
    }),
    markChannelRead: vi.fn(ok),
    markTimelineRead: vi.fn(ok),
    markAllChannelsRead: vi.fn(async () => []),
    markUnreadLocal: vi.fn(ok),
    markThrough: vi.fn(ok),
    enterChannel: vi.fn(async () => {}),
  } as unknown as UnreadCapability;
}

type WireIntent = {
  type: string;
  target: { channel_id: string; root_id?: string };
  message_id?: string;
};

const ROWS = [
  conversationRow(CHANNEL, { unread: false, preview: hex("a") }),
  conversationRow(DM, { kind: "dm", unread: true, preview: hex("c") }),
  threadRow(ROOT_A, CHANNEL, { unread: false }),
  threadRow(ROOT_B, CHANNEL, { unread: true, preview: hex("b") }),
];

/** The real store over a scripted relay: writes default to `applied`,
 * and `sent` is the intents of each request the relay received. */
async function setup(
  events: RelayEvent[] = [],
  rows: unknown[] = ROWS,
  answer: Record<string, unknown>[] | ((count: number) => unknown) = [],
  saved?: unknown,
  carried = true,
  mention = 0,
) {
  const relay = scriptedRelay();
  relay.read({
    rows,
    totals: totals({ dm: 1, thread: 1, mention }),
    next: null,
    marker: "1.0",
  });
  for (let i = 0; i < 8; i++)
    relay.read({ rows: [], totals: null, marker: `1.${i + 1}` });
  const request = relay.host.request;
  const waiting: { count: number; go: () => void }[] = [];
  relay.host.request = (path, body, signal) => {
    const intents = (body as { intents?: unknown[] } | undefined)?.intents;
    if (intents)
      relay.write(
        typeof answer === "function"
          ? answer(intents.length)
          : applied(intents.length, answer),
      );
    const response = request(path, body, signal);
    for (const wait of waiting)
      if (relay.writes().length >= wait.count) wait.go();
    return response;
  };
  const store = createTestStore({
    host: relay.host,
    storage: memoryStorage(saved),
    carried,
    nipRsSettled: true,
  });
  if (carried) store.settleCarryover();
  const base = nipRs();
  const byId = new Map(events.map((event) => [event.id, event]));
  const unread = createActivityUnread({
    base,
    store,
    viewer: me.pubkey,
    event: (id) => byId.get(id),
    seen: nothingSeen,
    markChannelsReadThrough: noBatch,
  });
  return {
    relay,
    store,
    base,
    unread,
    event: byId,
    get sent(): ReadIntent[][] {
      return relay.writes().map(
        (request) =>
          (request.body as { intents: WireIntent[] }).intents.map((intent) => ({
            type: intent.type,
            target: {
              channelId: intent.target.channel_id,
              ...(intent.target.root_id
                ? { rootId: intent.target.root_id }
                : {}),
            },
            ...(intent.message_id ? { messageId: intent.message_id } : {}),
          })) as ReadIntent[],
      );
    },
    loaded: () => store.sync(),
    /** Resolves once the relay has received `count` writes. */
    written: (count: number) =>
      relay.writes().length >= count
        ? Promise.resolve()
        : new Promise<void>((go) => waiting.push({ count, go })),
  };
}

test("reading an older message while scrolled up leaves the row's newer message unread", async () => {
  // The unread row shows hex("a") at 1796742805; the reader reads an earlier
  // message.
  const older = message(peer, CHANNEL, "earlier", 1796742700);
  const unreadRow = conversationRow(CHANNEL, {
    unread: true,
    preview: hex("a"),
  });
  // The relay answers the older mark with the row, still unread.
  const h = await setup([older], [unreadRow], [unreadRow]);
  await h.loaded();
  await h.unread.markTimelineRead(CHANNEL, [older.id]);
  expect(h.sent).toEqual([
    [
      {
        type: "mark_through",
        target: { channelId: CHANNEL },
        messageId: older.id,
      },
    ],
  ]);
  await h.store.whenFlushed();
  expect(h.store.snapshot().rows.get(`channel:${CHANNEL}`)?.unread).toBe(true);
});

test("before the list loads, NIP-RS answers unchanged", async () => {
  const h = await setup();
  expect(h.unread.inbox()).toBe(h.base.inbox());
  expect(h.unread.snapshot({ kind: "channel", channelId: CHANNEL })).toBe(
    h.base.snapshot({ kind: "channel", channelId: CHANNEL }),
  );
});

test("rows read on the relay show read in the Inbox and leave the thread list", async () => {
  const h = await setup();
  await h.loaded();
  // Read conversations stay, so Activity → All lists them and its own filter
  // decides what Unread only shows.
  expect(h.unread.inbox().items.map((item) => item.id)).toEqual([
    CHANNEL,
    ROOT_A,
    DM,
  ]);
  expect(unreadIds(h.unread)).toEqual([DM]);
  expect(h.unread.activity(CHANNEL).items?.map((item) => item.rootId)).toEqual([
    ROOT_B,
  ]);
  // The same snapshot until something changes.
  expect(h.unread.inbox()).toBe(h.unread.inbox());
  const channel = { kind: "channel", channelId: CHANNEL } as const;
  expect(h.unread.snapshot(channel)).toBe(h.unread.snapshot(channel));
  // The timeline is read on the relay, whatever local evidence shows.
  expect(h.unread.snapshot(channel).row).toMatchObject({
    observedCount: 0,
    attentionCount: 0,
    markedCount: 0,
  });
});

test("reading a selected DM keeps it in the Inbox, shown read, with Mark as unread to offer", async () => {
  const h = await setup(
    [],
    [conversationRow(DM, { kind: "dm", unread: true, preview: hex("c") })],
  );
  const dmItem = { ...inboxItem(DM), messageIds: [hex("c")], unreadCount: 2 };
  const unreadDm = {
    ...dmItem,
    manual: true,
    moreUnread: { count: 1, senders: [] },
    mention: { ...dmItem, unreadCount: 1 },
  } as unknown as InboxItem;
  vi.spyOn(h.base, "inbox").mockReturnValue({
    status: "ready",
    freshness: "observed",
    items: [unreadDm],
  });
  await h.loaded();
  expect(unreadIds(h.unread)).toEqual([DM]);
  await h.unread.markChannelRead(DM);
  // The relay lists it read: it stays in Activity, shown read with its
  // mention projection, so the page's selection and Mark as unread still
  // find it and its Unread-only filter keeps only what is unread.
  const [item] = h.unread.inbox().items;
  expect(item).toMatchObject({
    id: DM,
    unreadCount: 0,
    manual: false,
    mention: { unreadCount: 0 },
  });
  expect(item).not.toHaveProperty("moreUnread");
  expect(unreadIds(h.unread)).toEqual([]);
});

test("relayRead and relayUnread propagate through a Solo thread's muted projection", async () => {
  const soloThread = (unreadCount: number) =>
    ({
      id: `${CHANNEL}:${ROOT_A}`,
      channelId: CHANNEL,
      target: { kind: "thread" as const, channelId: CHANNEL, rootId: ROOT_A },
      rootId: ROOT_A,
      messageId: "reply-1",
      latestMessageId: "reply-1",
      messageIds: ["reply-1"],
      messages: [{ id: "reply-1", createdAt: 10, mentioned: false }],
      thread: true,
      mentioned: false,
      unreadCount,
      manual: false,
      readThrough: [],
    }) as unknown as InboxItem;
  const h = await setup(
    [],
    [
      conversationRow(CHANNEL, { kind: "solo", unread: false, muted: true }),
      threadRow(ROOT_A, CHANNEL, { unread: false }),
      threadRow(ROOT_B, CHANNEL, { unread: true }),
    ],
  );
  const readOnRelay = {
    ...soloThread(2),
    muted: soloThread(1),
  } as unknown as InboxItem;
  const unreadOnRelay = {
    ...soloThread(0),
    id: `${CHANNEL}:${ROOT_B}`,
    target: { kind: "thread" as const, channelId: CHANNEL, rootId: ROOT_B },
    rootId: ROOT_B,
    muted: {
      ...soloThread(0),
      id: `${CHANNEL}:${ROOT_B}`,
      target: { kind: "thread" as const, channelId: CHANNEL, rootId: ROOT_B },
      rootId: ROOT_B,
    },
  } as unknown as InboxItem;
  vi.spyOn(h.base, "inbox").mockReturnValue({
    status: "ready",
    freshness: "observed",
    items: [readOnRelay, unreadOnRelay],
  });
  await h.loaded();
  const [readItem, unreadItem] = h.unread.inbox().items;
  expect(readItem?.muted?.unreadCount).toBe(0);
  expect(unreadItem?.muted?.unreadCount).toBe(1);
});

test("itemReadOnRelay resolves a message-targeted thread item in a muted channel via rootId", async () => {
  const h = await setup(
    [],
    [
      conversationRow(CHANNEL, { unread: false, muted: true }),
      threadRow(ROOT_A, CHANNEL, { unread: false }),
    ],
  );
  const unloadedRootThread = {
    id: `${CHANNEL}:${ROOT_A}`,
    channelId: CHANNEL,
    target: {
      kind: "message" as const,
      channelId: CHANNEL,
      messageId: "reply-1",
    },
    rootId: ROOT_A,
    messageId: "reply-1",
    latestMessageId: "reply-1",
    messageIds: ["reply-1"],
    messages: [{ id: "reply-1", createdAt: 10, mentioned: false }],
    thread: true,
    mentioned: false,
    unreadCount: 1,
    manual: false,
    readThrough: [],
  } as unknown as InboxItem;
  vi.spyOn(h.base, "inbox").mockReturnValue({
    status: "ready",
    freshness: "observed",
    items: [unloadedRootThread],
  });
  await h.loaded();
  expect(h.unread.inbox().items[0]?.unreadCount).toBe(0);
});

test("a DM the relay lists unread shows unread, and one it lists read shows read, whatever local evidence says", async () => {
  const OTHER_DM = "5b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
  const h = await setup(
    [],
    [
      conversationRow(DM, { kind: "dm", unread: true }),
      conversationRow(OTHER_DM, { kind: "dm", unread: false }),
    ],
  );
  const dmItem = (channelId: string, unreadCount: number, manual = false) =>
    ({ ...inboxItem(channelId), unreadCount, manual }) as InboxItem;
  vi.spyOn(h.base, "inbox").mockReturnValue({
    status: "ready",
    freshness: "observed",
    // Flagged on another device: this one has it read, and no mark.
    items: [dmItem(DM, 0), dmItem(OTHER_DM, 2, true)],
  });
  await h.loaded();
  expect(unreadIds(h.unread)).toEqual([DM]);
  expect(h.unread.inbox().items.map((item) => item.id)).toEqual([DM, OTHER_DM]);
});

test("a thread or Solo chat the relay lists unread shows unread, and items it can't name stay read", async () => {
  const SOLO = "6c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f";
  const soloRow = (unread: boolean) =>
    conversationRow(SOLO, { kind: "solo", unread });
  const h = await setup(
    [],
    [
      conversationRow(CHANNEL, { unread: true }),
      soloRow(true),
      threadRow(ROOT_A, CHANNEL, { unread: true }),
      threadRow(ROOT_B, SOLO, { unread: false }),
    ],
  );
  const read = (item: InboxItem, fields: Partial<InboxItem> = {}) =>
    ({ ...item, unreadCount: 0, ...fields }) as InboxItem;
  const single = (channelId: string, messageId: string) => ({
    id: messageId,
    target: { kind: "message", channelId, messageId } as const,
  });
  vi.spyOn(h.base, "inbox").mockReturnValue({
    status: "ready",
    freshness: "observed",
    items: [
      read(inboxItem(CHANNEL, ROOT_A)),
      // Its thread's root is not loaded here.
      read(inboxItem(CHANNEL), {
        ...single(CHANNEL, hex("7")),
        rootId: ROOT_A,
      }),
      read(inboxItem(SOLO), { ...single(SOLO, hex("8")), timeline: true }),
      // The channel's row doesn't say which message is unread, and the Solo
      // chat's doesn't speak for its threads.
      read(inboxItem(CHANNEL), single(CHANNEL, hex("9"))),
      read(inboxItem(SOLO, ROOT_B)),
    ],
  });
  await h.loaded();
  expect(unreadIds(h.unread)).toEqual([ROOT_A, hex("7"), hex("8")]);
});

test("channel activity promotes locally-read threads the relay lists unread", async () => {
  const ROOT_C = hex("3");
  const MENTION_NEW = hex("4");
  const MENTION_OLD = hex("5");
  const REPLY_NEW = hex("6");
  const DM_ROOT = hex("7");
  const DM_REPLY = hex("8");
  const h = await setup(
    [],
    [
      conversationRow(CHANNEL, { unread: false }),
      conversationRow(DM, { kind: "dm", unread: false }),
      {
        ...threadRow(ROOT_A, CHANNEL, { unread: true, preview: MENTION_NEW }),
        read_through: { id: null, at: 100 },
      },
      {
        ...threadRow(ROOT_B, CHANNEL, { unread: true, preview: REPLY_NEW }),
        read_through: { id: null, at: 100 },
      },
      threadRow(ROOT_C, CHANNEL, { unread: false }),
      threadRow(DM_ROOT, DM, { unread: true, preview: DM_REPLY }),
    ],
  );
  const inboxListeners = new Set<() => void>();
  vi.spyOn(h.base, "subscribeInbox").mockImplementation((listener) => {
    inboxListeners.add(listener);
    return () => inboxListeners.delete(listener);
  });
  const emptyActivities = new Map<string, ReturnType<typeof h.base.activity>>();
  vi.spyOn(h.base, "activity").mockImplementation((channelId) => {
    let snapshot = emptyActivities.get(channelId);
    if (!snapshot) {
      snapshot = Object.freeze({
        channelId,
        coverage: "observed" as const,
        freshness: "observed" as const,
        items: [],
      });
      emptyActivities.set(channelId, snapshot);
    }
    return snapshot;
  });
  const readThread = (
    rootId: string,
    latestMessageId: string,
    createdAt: number,
    fields: Partial<InboxItem> = {},
  ) =>
    ({
      ...inboxItem(CHANNEL, rootId),
      latestMessageId,
      authorId: peer.pubkey,
      createdAt,
      preview: `preview ${rootId.slice(0, 4)}`,
      unreadCount: 0,
      ...fields,
    }) as InboxItem;
  let currentInbox: InboxSnapshot = {
    status: "ready",
    freshness: "observed",
    items: [],
  };
  vi.spyOn(h.base, "inbox").mockImplementation(() => currentInbox);
  const unread = createActivityUnread({
    base: h.base,
    store: h.store,
    viewer: me.pubkey,
    event: (id) => h.event.get(id),
    seen: nothingSeen,
    projection: (channelId, messageId) =>
      channelId === DM && messageId === DM_REPLY
        ? {
            rootId: DM_ROOT,
            reply: true,
            authorId: peer.pubkey,
            preview: "dm thread reply",
            previewMessageId: DM_REPLY,
            previewMentions: { content: "dm thread reply", mentions: [] },
            createdAt: 250,
          }
        : undefined,
    markChannelsReadThrough: noBatch,
  });
  const activityNotified = vi.fn();
  const stop = unread.subscribeActivity(CHANNEL, activityNotified);
  await h.loaded();
  expect(unread.activity(CHANNEL).items).toEqual([]);
  expect(unread.activity(DM).items).toMatchObject([
    {
      channelId: DM,
      rootId: DM_ROOT,
      latestMessageId: DM_REPLY,
      preview: "dm thread reply",
      unreadCount: 1,
      participating: true,
    },
  ]);

  // Once the threads' Inbox items load locally, subscribeActivity hears it and
  // activity(CHANNEL) surfaces the relay-unread threads newest first.
  activityNotified.mockClear();
  currentInbox = {
    status: "ready",
    freshness: "observed",
    items: [
      readThread(ROOT_A, MENTION_NEW, 200, {
        mentioned: true,
        messages: [{ id: MENTION_NEW, createdAt: 200, mentioned: true }],
        mention: readThread(ROOT_A, MENTION_NEW, 200, {
          messageIds: [MENTION_NEW],
        }),
      }),
      // Older read mention with a future-skewed author timestamp (> row.readAt)
      // is not resurfaced as an unread mention, while the newer non-mention
      // reply still lists the thread.
      readThread(ROOT_B, REPLY_NEW, 150, {
        mentioned: true,
        messages: [
          { id: MENTION_OLD, createdAt: 500, mentioned: true },
          { id: REPLY_NEW, createdAt: 150, mentioned: false },
        ],
        mention: readThread(ROOT_B, MENTION_OLD, 500, {
          messageIds: [MENTION_OLD],
        }),
      }),
      readThread(ROOT_C, hex("9"), 300),
    ],
  };
  for (const listener of inboxListeners) listener();
  expect(activityNotified).toHaveBeenCalledTimes(1);
  const first = unread.activity(CHANNEL);
  expect(first.items).toMatchObject([
    {
      rootId: ROOT_A,
      latestMessageId: MENTION_NEW,
      unreadCount: 1,
      mention: { messageId: MENTION_NEW },
    },
    {
      rootId: ROOT_B,
      latestMessageId: REPLY_NEW,
      unreadCount: 1,
      participating: true,
    },
  ]);
  expect(first.items?.[1]?.mention).toBeUndefined();
  // An unrelated Inbox update keeps the exact same snapshot identity.
  currentInbox = {
    ...currentInbox,
    items: [...currentInbox.items, inboxItem(DM)],
  };
  expect(unread.activity(CHANNEL)).toBe(first);
  stop();
});

test("channel activity promotes muted locally-marked threads and rejects malformed relay rows", async () => {
  const OTHER_CHANNEL = "other-channel";
  const MUTED_MARKED = hex("3");
  const MUTED_AND_UNREAD = hex("4");
  const WRONG_CHANNEL = hex("5");
  const FORGED_DM_THREAD = hex("6");
  const FORGED_DM_REPLY = hex("7");
  const h = await setup(
    [],
    [
      // Forged kind: "dm" on a non-DM channel.
      conversationRow(CHANNEL, { kind: "dm", unread: false }),
      // Muted thread marked unread locally.
      {
        ...threadRow(MUTED_MARKED, CHANNEL, { unread: false }),
        state: "muted",
      },
      // Malformed row with both muted and unread set.
      {
        ...threadRow(MUTED_AND_UNREAD, CHANNEL, { unread: true }),
        state: "muted",
      },
      // Thread row claiming another channel_id for a root in CHANNEL.
      threadRow(WRONG_CHANNEL, OTHER_CHANNEL, { unread: true }),
      // Unfollowed thread on a channel the relay mislabeled kind: "dm".
      threadRow(FORGED_DM_THREAD, CHANNEL, {
        unread: true,
        preview: FORGED_DM_REPLY,
      }),
    ],
  );
  const emptyActivities = new Map<string, ReturnType<typeof h.base.activity>>();
  vi.spyOn(h.base, "activity").mockImplementation((channelId) => {
    let snapshot = emptyActivities.get(channelId);
    if (!snapshot) {
      snapshot = Object.freeze({
        channelId,
        coverage: "observed" as const,
        freshness: "observed" as const,
        items: [],
      });
      emptyActivities.set(channelId, snapshot);
    }
    return snapshot;
  });
  const currentInbox: InboxSnapshot = {
    status: "ready",
    freshness: "observed",
    items: [
      {
        ...inboxItem(CHANNEL, MUTED_MARKED),
        latestMessageId: hex("a"),
        authorId: peer.pubkey,
        createdAt: 200,
        preview: "marked in muted thread",
        unreadCount: 0,
        manual: true,
      } as InboxItem,
      {
        ...inboxItem(CHANNEL, MUTED_AND_UNREAD),
        latestMessageId: hex("b"),
        authorId: peer.pubkey,
        createdAt: 210,
        preview: "malformed muted unread",
        unreadCount: 0,
        manual: false,
      } as InboxItem,
      {
        ...inboxItem(CHANNEL, WRONG_CHANNEL),
        latestMessageId: hex("c"),
        authorId: peer.pubkey,
        createdAt: 220,
        preview: "wrong channel thread",
        unreadCount: 0,
        manual: false,
      } as InboxItem,
    ],
  };
  vi.spyOn(h.base, "inbox").mockImplementation(() => currentInbox);
  const unread = createActivityUnread({
    base: h.base,
    store: h.store,
    viewer: me.pubkey,
    event: (id) => h.event.get(id),
    seen: nothingSeen,
    isDm: (channelId) => channelId === DM,
    projection: (channelId, messageId) =>
      channelId === CHANNEL && messageId === FORGED_DM_REPLY
        ? {
            rootId: FORGED_DM_THREAD,
            reply: true,
            authorId: peer.pubkey,
            preview: "unfollowed thread",
            previewMessageId: FORGED_DM_REPLY,
            previewMentions: { content: "unfollowed thread", mentions: [] },
            createdAt: 230,
          }
        : undefined,
    markChannelsReadThrough: noBatch,
  });
  await h.loaded();
  expect(unread.activity(CHANNEL).items).toMatchObject([
    {
      rootId: MUTED_MARKED,
      preview: "marked in muted thread",
      relayOnly: true,
    },
  ]);
});

test("live messages count only the relay's eligible kinds", () => {
  const event = message(peer, CHANNEL, "hello", 5);
  expect(liveMessage(event, me.pubkey)?.channelId).toBe(CHANNEL);
  for (const kind of [40002, 45001, 45003])
    expect(liveMessage({ ...event, kind }, me.pubkey)).toBeDefined();
  // A diff message (40008) is not activity on the relay.
  expect(liveMessage({ ...event, kind: 40008 }, me.pubkey)).toBeUndefined();
});

test("a live Also send to channel reply counts in the channel only when it answers the thread's root", () => {
  const sent = (parent: string) =>
    liveMessage(
      message(peer, CHANNEL, "also sent", 5, [
        ["e", ROOT_A, "", "root"],
        ["e", parent, "", "reply"],
        ["broadcast", "1"],
      ]),
      me.pubkey,
    )?.broadcast;
  expect(sent(ROOT_A)).toBe(true);
  expect(sent(hex("3"))).toBe(false);
});

test("a muted channel with a mention for you stays bold", async () => {
  const h = await setup(
    [],
    [conversationRow(CHANNEL, { unread: false, muted: true })],
  );
  await h.loaded();
  const channel = { kind: "channel", channelId: CHANNEL } as const;
  const snapshot = h.unread.snapshot(channel);
  expect(snapshot.row).toMatchObject({ observedCount: 3, attentionCount: 1 });
  expect(rowUnread(snapshot, false, true)).toBe(true);
});

test("a channel read marks its timeline and its unread threads", async () => {
  const h = await setup();
  await h.loaded();
  await h.unread.markChannelRead(CHANNEL);
  expect(h.sent).toEqual([
    [
      {
        type: "mark_through",
        target: { channelId: CHANNEL },
        messageId: hex("a"),
      },
      {
        type: "mark_through",
        target: { channelId: CHANNEL, rootId: ROOT_B },
        messageId: hex("b"),
      },
    ],
  ]);
});

test("mark all read sends one mark per unread row", async () => {
  const h = await setup();
  await h.loaded();
  await h.unread.markAllChannelsRead();
  expect(h.sent[0]?.map((intent) => intent.target)).toEqual([
    { channelId: DM },
    { channelId: CHANNEL, rootId: ROOT_B },
  ]);
});

test.each(["markAllChannelsRead", "markChannelRead"] as const)(
  "%s reads muted rows not read yet while the relay counts a mention unread",
  async (mark) => {
    const unknown = { id: null, at: 1796742805 };
    const rows = [
      {
        ...conversationRow(CHANNEL, { unread: false, muted: true }),
        read_through: unknown,
      },
      {
        ...threadRow(ROOT_A, CHANNEL, { unread: false }),
        state: "muted",
        read_through: unknown,
      },
      threadRow(ROOT_B, CHANNEL, { unread: false }),
      // Muted, with every message deleted since it was read.
      {
        ...threadRow(hex("4"), CHANNEL, { unread: false }),
        state: "muted",
        preview: null,
      },
      // Muted, with a newest reply from before your account: the relay names
      // no message you read it through, however often it is marked.
      {
        ...threadRow(hex("5"), CHANNEL, { unread: false }),
        state: "muted",
        read_through: { id: null, at: unknown.at + 1 },
      },
      // Muted, and already read through its newest reply.
      {
        ...threadRow(hex("3"), CHANNEL, { unread: false, preview: hex("b") }),
        state: "muted",
      },
    ];
    const h = await setup([], rows, [], undefined, true, 1);
    await h.loaded();
    if (mark === "markChannelRead") await h.unread.markChannelRead(CHANNEL);
    else await h.unread.markAllChannelsRead(new Set([CHANNEL]));
    expect(h.sent[0]?.map((intent) => intent.target)).toEqual([
      { channelId: CHANNEL },
      { channelId: CHANNEL, rootId: ROOT_A },
    ]);
  },
);

test("mark all read in one workspace leaves the other workspaces unread and unwritten", async () => {
  const h = await setup();
  await h.loaded();
  const workspace = new Set([CHANNEL]);
  await h.unread.markAllChannelsRead(workspace);
  // The DM is unread on the relay but outside the workspace: no mark, and
  // the local sweep is told to leave it.
  expect(h.base.markAllChannelsRead).toHaveBeenCalledWith(workspace);
  expect(h.sent[0]?.map((intent) => intent.target)).toEqual([
    { channelId: CHANNEL, rootId: ROOT_B },
  ]);
});

test("Mark as unread on a message is sent from that message, in the place it was marked", async () => {
  const root = message(peer, CHANNEL, "root", 4);
  const reply = message(peer, CHANNEL, "reply", 5, [
    ["e", root.id, "", "reply"],
  ]);
  const both = message(peer, CHANNEL, "reply sent to the channel too", 6, [
    ["e", root.id, "", "reply"],
    ["broadcast", "1"],
  ]);
  const h = await setup([root, reply, both]);
  await h.loaded();
  const channel = { channelId: CHANNEL };
  const thread = { channelId: CHANNEL, rootId: root.id };
  let writes = 0;
  for (const [{ id: messageId }, viewRoot, target] of [
    [root, undefined, channel],
    [root, root.id, thread],
    [both, undefined, channel],
    [both, root.id, thread],
    [reply, undefined, thread],
  ] as const) {
    await h.unread.markUnreadLocal(
      { kind: "message", channelId: CHANNEL, messageId },
      viewRoot,
    );
    await h.written(++writes);
    expect(h.sent.at(-1)).toEqual([{ type: "mark_unread", target, messageId }]);
  }
});

test("Mark as unread on a channel is sent to the relay", async () => {
  const h = await setup();
  await h.loaded();
  await h.unread.markUnreadLocal({ kind: "channel", channelId: CHANNEL });
  expect(h.sent).toEqual([
    [{ type: "mark_unread", target: { channelId: CHANNEL } }],
  ]);
});

test("dwell reads only messages that tag you; bottom dwell marks through", async () => {
  const plain = message(peer, CHANNEL, "hello", 5);
  const mention = message(peer, CHANNEL, "hi", 6, [["p", me.pubkey]]);
  const h = await setup(
    [plain, mention],
    [conversationRow(CHANNEL, { unread: true, preview: mention.id })],
  );
  await h.loaded();
  const reading = h.unread.reading(CHANNEL);
  await reading.observe([plain.id, mention.id]);
  await reading.catchUp(mention.id);
  await vi.waitFor(() => expect(h.sent).toHaveLength(2));
  expect(h.sent).toEqual([
    [
      {
        type: "mark_read",
        target: { channelId: CHANNEL },
        messageId: mention.id,
      },
    ],
    [
      {
        type: "mark_through",
        target: { channelId: CHANNEL },
        messageId: mention.id,
      },
    ],
  ]);
});

test("staying at the bottom marks through once while the relay row stays read", async () => {
  const post = message(peer, CHANNEL, "hello", 5);
  const h = await setup(
    [post],
    [conversationRow(CHANNEL, { unread: true, preview: post.id })],
  );
  await h.loaded();
  const through = [
    {
      type: "mark_through",
      target: { channelId: CHANNEL },
      messageId: post.id,
    },
  ];
  const dwell = () => h.unread.reading(CHANNEL).catchUp(post.id);
  // A mark the relay refuses leaves the row unread, so the next dwell sends
  // it again.
  h.relay.write({ outcomes: ["invalid"], rows: [] });
  await dwell();
  await vi.waitFor(() => expect(h.store.heldCount).toBe(0));
  for (let at = 0; at < 3; at++) await dwell();
  await vi.waitFor(() => expect(h.store.heldCount).toBe(0));
  expect(h.sent).toEqual([through, through]);
  // Marked unread (here or on another device), it is marked again.
  await h.unread.markUnreadLocal({ kind: "channel", channelId: CHANNEL });
  await dwell();
  await dwell();
  await h.written(4);
  expect(h.sent.slice(2)).toEqual([
    [{ type: "mark_unread", target: { channelId: CHANNEL } }],
    through,
  ]);
});

test("rereading a muted channel marks it every time", async () => {
  // A muted row never lists unread, so Mark as unread on another device
  // would not show: every reread must clear it.
  const post = message(peer, CHANNEL, "post", 100);
  const h = await setup(
    [post],
    [
      conversationRow(CHANNEL, {
        unread: false,
        muted: true,
        preview: post.id,
      }),
    ],
  );
  await h.loaded();
  for (let at = 0; at < 2; at++) {
    const reading = h.unread.reading(CHANNEL);
    reading.view([post.id], () => true);
    await reading.catchUp(post.id);
    await vi.waitFor(() => expect(h.store.heldCount).toBe(0));
  }
  expect(h.sent).toHaveLength(2);
});

const ROOT = hex("9");
const reply = (content: string, created: number, tags: string[][] = []) =>
  message(peer, CHANNEL, content, created, [
    ["e", ROOT, "", "root"],
    ["e", ROOT, "", "reply"],
    ...tags,
  ]);

test("an unseen unread preview does not resend an applied broadcast", async () => {
  const post = message(peer, CHANNEL, "post", 100);
  const broadcast = reply("also sent", 200, [["broadcast", "1"]]);
  const delayed = message(peer, CHANNEL, "delayed", 50);
  const rows = [
    conversationRow(CHANNEL, { preview: delayed.id, unread: true }),
  ];
  let writes = 0;
  const h = await setup([post, broadcast, delayed], rows, (count) => {
    writes++;
    if (writes === 1) return { outcomes: ["applied", "invalid"], rows };
    if (writes < 4) return applied(count, rows);
    // Removing the delayed post exposes the unread broadcast again.
    return applied(count, [
      conversationRow(CHANNEL, { preview: broadcast.id, unread: writes === 4 }),
    ]);
  });
  await h.loaded();
  const reading = h.unread.reading(CHANNEL);
  reading.view([post.id, broadcast.id], () => true);
  for (let i = 0; i < 5; i++) {
    await reading.catchUp(post.id);
    await h.store.whenFlushed();
    if (i === 2)
      expect(h.store.snapshot().rows.get(`channel:${CHANNEL}`)?.unread).toBe(
        true,
      );
  }
  expect(
    h.sent.map((batch) =>
      batch.map((mark) => "messageId" in mark && mark.messageId),
    ),
  ).toEqual([
    [post.id, broadcast.id],
    [post.id, broadcast.id],
    [post.id],
    [post.id],
    [post.id, broadcast.id],
  ]);
});

/** Each case: the messages in arrival order, the timeline's bottom (the
 * catch-up message), which ones the reader was shown, the relay row's preview
 * (the newest arrival unless given), and the anchors sent. */
test.each([
  {
    name: "an Also send to channel reply shown at the bottom",
    root: undefined,
    posts: () => {
      const post = message(peer, CHANNEL, "post", 100);
      return [post, reply("also sent", 200, [["broadcast", "1"]])];
    },
    bottom: 0,
    shown: [0, 1],
    anchors: [0, 1],
  },
  {
    // The row still previews the reply: the post arrived later, replayed.
    name: "a replayed post above an older Also send to channel reply",
    root: undefined,
    posts: () => [
      message(peer, CHANNEL, "post", 100),
      reply("also sent", 200, [["broadcast", "1"]]),
      message(peer, CHANNEL, "replayed", 150),
    ],
    bottom: 2,
    shown: [0, 1, 2],
    preview: 1,
    anchors: [2, 1],
  },
  {
    name: "a deeper reply also sent to the channel",
    root: undefined,
    posts: () => {
      const sent = reply("also sent", 200, [["broadcast", "1"]]);
      return [
        message(peer, CHANNEL, "post", 100),
        sent,
        // The relay counts only a reply to a top-level message in the channel.
        message(peer, CHANNEL, "deeper", 300, [
          ["e", ROOT, "", "root"],
          ["e", sent.id, "", "reply"],
          ["broadcast", "1"],
        ]),
      ];
    },
    bottom: 0,
    shown: [0, 1, 2],
    preview: 1,
    anchors: [0, 1],
  },
  ...[undefined, ROOT].flatMap((root) => {
    const post = (content: string, created: number, tags: string[][] = []) =>
      root
        ? reply(content, created, tags)
        : message(peer, CHANNEL, content, created, tags);
    const where = root ? "in a thread" : "in a channel";
    return [
      {
        name: `a delayed send ${where}`,
        root,
        posts: () => [post("live", 105), post("queued", 100)],
        bottom: 0,
        shown: [0, 1],
        anchors: [0, 1],
      },
      {
        name: `an older arrival never shown ${where}`,
        root,
        posts: () => [post("live", 105), post("queued", 100)],
        bottom: 0,
        shown: [0],
        anchors: [0],
      },
    ];
  }),
])("bottom dwell marks the relay's newest message: $name", async (spec) => {
  const posts = spec.posts();
  const head = posts.at("preview" in spec ? spec.preview : -1) as RelayEvent;
  const h = await setup(posts, [
    spec.root
      ? threadRow(spec.root, CHANNEL, { unread: true, preview: head.id })
      : conversationRow(CHANNEL, { unread: true, preview: head.id }),
  ]);
  await h.loaded();
  const reading = h.unread.reading(CHANNEL, spec.root);
  reading.view(
    spec.shown.map((at) => (posts[at] as RelayEvent).id),
    () => true,
  );
  await reading.catchUp((posts[spec.bottom] as RelayEvent).id, spec.root);
  await h.written(1);
  expect(h.sent).toEqual([
    spec.anchors.map((at) => ({
      type: "mark_through",
      target: spec.root
        ? { channelId: CHANNEL, rootId: spec.root }
        : { channelId: CHANNEL },
      messageId: (posts[at] as RelayEvent).id,
    })),
  ]);
});

test("entering a channel sends nothing", async () => {
  const h = await setup();
  await h.loaded();
  await h.unread.enterChannel(CHANNEL, true);
  expect(h.sent).toEqual([]);
});

test("a dwell the lease declined sends nothing to the relay", async () => {
  const mention = message(peer, CHANNEL, "hi", 6, [["p", me.pubkey]]);
  const h = await setup([mention]);
  await h.loaded();
  // A Mark as unread during the dwell timer invalidated the lease.
  vi.spyOn(h.base, "reading").mockReturnValue({
    view() {},
    observe: async () => [],
    catchUp: async () => false,
    dispose() {},
  });
  const reading = h.unread.reading(CHANNEL);
  await reading.observe([mention.id]);
  await reading.catchUp(mention.id);
  expect(h.sent).toEqual([]);
});

test("a channel's top-level fields follow its relay row too", async () => {
  const h = await setup();
  const local = h.base.snapshot.bind(h.base);
  // No local evidence for the DM, which the relay shows unread.
  vi.spyOn(h.base, "snapshot").mockImplementation((target) =>
    target.channelId === DM
      ? {
          ...local(target),
          observedCount: null,
          attentionCount: null,
          coverage: "unknown",
        }
      : local(target),
  );
  await h.loaded();
  // The timeline is read on the relay, though local evidence shows 3.
  expect(
    h.unread.snapshot({ kind: "channel", channelId: CHANNEL }),
  ).toMatchObject({ observedCount: 0, attentionCount: 0, manual: "none" });
  // Unread on the relay with no local evidence: Mark as read shows, Escape
  // stops there, and an archived DM appears.
  // Coverage stays local: the timeline's reading gate and the community
  // `known` check still wait for evidence of their own.
  expect(h.unread.snapshot({ kind: "channel", channelId: DM })).toMatchObject({
    observedCount: 1,
    coverage: "unknown",
  });
});

test("one unsubscribe leaves the same listener on its other targets", async () => {
  const h = await setup();
  await h.loaded();
  const listener = vi.fn();
  const stop = h.unread.subscribe(
    { kind: "channel", channelId: CHANNEL },
    listener,
  );
  h.unread.subscribe({ kind: "channel", channelId: DM }, listener);
  stop();
  const live = liveMessage(message(peer, CHANNEL, "hello", 50), me.pubkey);
  if (live) h.store.observe(live);
  expect(listener).toHaveBeenCalled();
});

test("display local keeps base UI reads while still sending dwell mark_read", async () => {
  const mention = message(peer, CHANNEL, "hi", 6, [["p", me.pubkey]]);
  const h = await setup(
    [mention],
    [conversationRow(CHANNEL, { unread: true, preview: mention.id })],
  );
  // Base NIP-RS reports CHANNEL as read, while the relay row is unread.
  const readSnapshot: UnreadSnapshot = {
    target: { kind: "channel", channelId: CHANNEL },
    observedCount: 0,
    attentionCount: 0,
    coverage: "observed",
    freshness: "observed",
    manual: "none",
  };
  vi.spyOn(h.base, "snapshot").mockReturnValue(readSnapshot);
  const shadow = createActivityUnread({
    base: h.base,
    store: h.store,
    viewer: me.pubkey,
    event: (id) => h.event.get(id),
    seen: nothingSeen,
    display: "local",
    markChannelsReadThrough: noBatch,
  });
  await h.loaded();
  expect(shadow.snapshot({ kind: "channel", channelId: CHANNEL })).toBe(
    readSnapshot,
  );
  expect(shadow.inbox()).toBe(h.base.inbox());
  expect(shadow.activity(CHANNEL)).toEqual(h.base.activity(CHANNEL));
  // Write side still forwards dwell marks to the relay store.
  await shadow.reading(CHANNEL).observe([mention.id]);
  await vi.waitFor(() => expect(h.sent).toHaveLength(1));
  expect(h.sent).toEqual([
    [
      {
        type: "mark_read",
        target: { channelId: CHANNEL },
        messageId: mention.id,
      },
    ],
  ]);
});

test("markAllChannelsRead captures previews at click time so a message arriving during local save stays unread", async () => {
  const msgA = message(peer, CHANNEL, "first", 10);
  const msgB = message(peer, CHANNEL, "second", 20);
  const h = await setup(
    [msgA],
    [conversationRow(CHANNEL, { unread: true, preview: msgA.id })],
  );
  await h.loaded();
  // Hold writes so the mark enters `store.held`, then flush with `applied` and no echoed rows.
  h.store.setCarried(false);

  let releaseLocal!: () => void;
  vi.spyOn(h.base, "markAllChannelsRead").mockImplementation(
    () =>
      new Promise((resolve) => {
        releaseLocal = () => resolve({} as never);
      }),
  );

  const sweep = h.unread.markAllChannelsRead();
  // Message B arrives while the local save is still pending.
  h.store.observe({
    channelId: CHANNEL,
    id: msgB.id,
    pubkey: peer.pubkey,
    createdAt: 20,
    own: false,
    broadcast: false,
    agents: false,
  });
  releaseLocal();
  await sweep;

  // Held view must NOT hide B behind the older click-time mark_through(A).
  expect(h.store.snapshot().rows.get(`channel:${CHANNEL}`)?.unread).toBe(true);

  // Even after the relay responds `applied` with no echoed rows, B stays unread.
  h.relay.write({ outcomes: ["applied"], rows: [] });
  h.relay.read({ rows: [], totals: null, marker: "100.6" });
  h.store.setCarried(true);
  await h.store.whenFlushed();
  expect(h.store.snapshot().rows.get(`channel:${CHANNEL}`)?.unread).toBe(true);
});

test("markAllChannelsRead skips scopes marked unread while the sweep is saving locally", async () => {
  const msgX = message(peer, CHANNEL, "x", 10);
  const msgY = message(peer, DM, "y", 11);
  const h = await setup(
    [msgX, msgY],
    [
      conversationRow(CHANNEL, { unread: true, preview: msgX.id }),
      conversationRow(DM, { kind: "dm", unread: true, preview: msgY.id }),
    ],
  );
  await h.loaded();

  let releaseSweep!: () => void;
  vi.spyOn(h.base, "markAllChannelsRead").mockImplementation(
    () =>
      new Promise((resolve) => {
        releaseSweep = () => resolve({} as never);
      }),
  );
  vi.spyOn(h.base, "markUnreadLocal").mockResolvedValue({} as never);

  const sweep = h.unread.markAllChannelsRead();
  // While the sweep is awaiting local saves, the user manually marks CHANNEL unread.
  await h.unread.markUnreadLocal({ kind: "channel", channelId: CHANNEL });
  releaseSweep();
  await sweep;
  await h.store.whenFlushed();

  // Relay must receive mark_unread(CHANNEL) and mark_through(DM), NEVER the superseded mark_through(CHANNEL).
  expect(h.sent).toEqual([
    [{ type: "mark_unread", target: { channelId: CHANNEL } }],
    [
      {
        type: "mark_through",
        target: { channelId: DM },
        messageId: msgY.id,
      },
    ],
  ]);
  expect(h.store.snapshot().rows.get(`channel:${CHANNEL}`)?.unread).toBe(true);
  expect(h.store.snapshot().rows.get(`dm:${DM}`)?.unread).toBe(false);
});

test("ordinary non-broadcast DM thread reply stays unread in Activity when the DM row is read and the thread row is unread", async () => {
  const dmRoot = message(me, DM, "root", 10);
  const dmReply = message(peer, DM, "reply in dm thread", 20, [
    ["e", dmRoot.id, "", "reply"],
  ]);
  const h = await setup(
    [dmRoot, dmReply],
    [
      conversationRow(DM, { kind: "dm", unread: false, preview: dmRoot.id }),
      {
        kind: "thread",
        id: dmRoot.id,
        channel_id: DM,
        root_id: dmRoot.id,
        at: 20,
        preview: { id: dmReply.id, pubkey: peer.pubkey, created_at: 20 },
        unread: true,
        state: "default",
      },
    ],
  );
  await h.loaded();
  const dmItem = h.unread.inbox().items.find((item) => item.channelId === DM);
  expect(dmItem).toBeDefined();
  expect(dmItem?.unreadCount).toBeGreaterThan(0);
});

test("thread and root-message snapshots honor relay row state while preserving device-local marks", async () => {
  const root = message(peer, CHANNEL, "root mention", 10);
  const reply = message(peer, CHANNEL, "reply", 11, [
    ["e", root.id, "", "reply"],
  ]);
  const unreadRoot = message(peer, CHANNEL, "unread thread root", 12);
  const h = await setup(
    [root, reply, unreadRoot],
    [
      conversationRow(CHANNEL, { unread: true, preview: unreadRoot.id }),
      threadRow(root.id, CHANNEL, { unread: false }),
      threadRow(unreadRoot.id, CHANNEL, { unread: true, preview: hex("d") }),
    ],
  );
  const threadTarget = {
    kind: "thread" as const,
    channelId: CHANNEL,
    rootId: root.id,
  };
  const rootTarget = {
    kind: "message" as const,
    channelId: CHANNEL,
    messageId: root.id,
  };
  const unreadThreadTarget = {
    kind: "thread" as const,
    channelId: CHANNEL,
    rootId: unreadRoot.id,
  };
  let baseThread: UnreadSnapshot = {
    target: threadTarget,
    observedCount: 2,
    attentionCount: 2,
    coverage: "observed",
    freshness: "observed",
    manual: "local-only",
  };
  let baseRoot: UnreadSnapshot = {
    target: rootTarget,
    observedCount: 1,
    attentionCount: 1,
    coverage: "observed",
    freshness: "observed",
    manual: "none",
  };
  const baseUnreadThread: UnreadSnapshot = {
    target: unreadThreadTarget,
    observedCount: 0,
    attentionCount: 0,
    coverage: "observed",
    freshness: "observed",
    manual: "none",
  };
  vi.spyOn(h.base, "snapshot").mockImplementation((target) => {
    if (target.kind === "thread" && target.rootId === root.id)
      return baseThread;
    if (target.kind === "thread" && target.rootId === unreadRoot.id)
      return baseUnreadThread;
    if (target.kind === "message" && target.messageId === root.id)
      return baseRoot;
    return {
      target,
      observedCount: 0,
      attentionCount: 0,
      coverage: "observed",
      freshness: "observed",
      manual: "none",
    };
  });

  await h.loaded();

  // Relay-read thread suppresses both thread and root-message local counts,
  // even when the enclosing channel has other unread messages.
  const readThread = h.unread.snapshot(threadTarget);
  expect(readThread).toBe(h.unread.snapshot(threadTarget));
  expect(readThread).toMatchObject({
    observedCount: 0,
    attentionCount: 0,
    manual: "none",
    row: { observedCount: 0, attentionCount: 0, markedCount: 0 },
  });
  const readRoot = h.unread.snapshot(rootTarget);
  expect(readRoot).toBe(h.unread.snapshot(rootTarget));
  expect(readRoot).toMatchObject({
    observedCount: 0,
    attentionCount: 0,
    manual: "none",
  });

  // Device-local reply marks survive a relay-read thread row.
  baseThread = {
    ...baseThread,
    marked: Object.freeze({ count: 1, attention: 1 }),
  };
  expect(h.unread.snapshot(threadTarget)).toMatchObject({
    observedCount: 1,
    attentionCount: 1,
    manual: "none",
    row: { observedCount: 1, attentionCount: 1, markedCount: 0 },
  });

  // Device-local root marks survive a relay-read thread row.
  baseRoot = {
    ...baseRoot,
    manual: "local-only",
    marked: Object.freeze({ count: 1, attention: 1 }),
  };
  expect(h.unread.snapshot(rootTarget)).toBe(baseRoot);

  // Relay-unread thread projects row unread without inflating top-level
  // observedCount (so ThreadPanel does not page for locally absent replies).
  expect(h.unread.snapshot(unreadThreadTarget)).toMatchObject({
    observedCount: 0,
    attentionCount: 0,
    row: { observedCount: 1, attentionCount: 0, markedCount: 0 },
  });
});

test("prepareThreadRead and markUnreadLocal handle relay-only threads without local root evidence", async () => {
  const relayRoot = hex("e");
  const relayReply = hex("f");
  const missingRoot = hex("d");
  const h = await setup(
    [],
    [
      conversationRow(CHANNEL, { unread: false, preview: hex("a") }),
      threadRow(relayRoot, CHANNEL, { unread: true, preview: relayReply }),
    ],
  );
  const target = {
    kind: "thread" as const,
    channelId: CHANNEL,
    rootId: relayRoot,
  };
  const missingTarget = {
    kind: "thread" as const,
    channelId: CHANNEL,
    rootId: missingRoot,
  };
  vi.spyOn(h.base, "snapshot").mockImplementation((t) => ({
    target: t,
    observedCount: null,
    attentionCount: null,
    coverage: "unknown",
    freshness: "unknown",
    manual: "none",
  }));
  Object.assign(h.base, {
    prepareChannelRead: vi.fn(() => async () => ({
      operationId: "channel",
      durability: "saved" as const,
      sync: "pending" as const,
    })),
    prepareThreadRead: vi.fn(() => {
      throw new Error("Verified readable message evidence unavailable");
    }),
    markUnreadLocal: vi.fn(async () => {
      throw new Error("Verified readable message evidence unavailable");
    }),
  });

  await h.loaded();
  expect(h.unread.snapshot(target)).toMatchObject({
    coverage: "unknown",
    row: { observedCount: 1, attentionCount: 0 },
  });

  // Clearing a relay-only unread thread sends mark_through using the relay
  // row's preview ID and clears its projected row unread state.
  await h.unread.prepareThreadRead(CHANNEL, relayRoot)();
  expect(h.sent.at(-1)).toEqual([
    {
      type: "mark_through",
      target: { channelId: CHANNEL, rootId: relayRoot },
      messageId: relayReply,
    },
  ]);
  expect(h.unread.snapshot(target)).toMatchObject({
    row: { observedCount: 0, attentionCount: 0 },
  });

  // Marking the same relay-listed thread unread again works without local root.
  await h.unread.markUnreadLocal(target);
  expect(h.sent.at(-1)).toEqual([
    {
      type: "mark_unread",
      target: { channelId: CHANNEL, rootId: relayRoot },
    },
  ]);
  expect(h.unread.snapshot(target)).toMatchObject({
    row: { observedCount: 1, attentionCount: 0 },
  });

  // An unloaded thread not listed by the relay still throws the base error.
  expect(() => h.unread.prepareThreadRead(CHANNEL, missingRoot)).toThrow(
    "Verified readable message evidence unavailable",
  );
  await expect(h.unread.markUnreadLocal(missingTarget)).rejects.toThrow(
    "Verified readable message evidence unavailable",
  );
});

test("reading lease defaults fail closed when base returns undefined", async () => {
  const mention = message(peer, CHANNEL, "ping", 1796742805, [
    ["p", me.pubkey],
  ]);
  const h = await setup([mention]);
  await h.loaded();
  vi.spyOn(h.base, "reading").mockReturnValue({
    view() {},
    observe: async () => undefined,
    catchUp: async () => undefined,
    dispose() {},
  } as unknown as ReturnType<UnreadCapability["reading"]>);

  const handle = h.unread.reading(CHANNEL);
  expect(await handle.observe([mention.id])).toEqual([]);
  expect(await handle.catchUp(mention.id)).toBe(false);
  expect(h.sent).toEqual([]);
});

test("markTimelineRead sends every distinct known anchor so future-dated created_at cannot hide a later arrival", async () => {
  const futureSkewed = message(peer, CHANNEL, "future clock", 1796743400);
  const laterArrival = message(peer, CHANNEL, "honest clock", 1796742805);
  const h = await setup([futureSkewed, laterArrival]);
  await h.loaded();

  await h.unread.markTimelineRead(CHANNEL, [
    futureSkewed.id,
    laterArrival.id,
    futureSkewed.id,
  ]);

  expect(h.sent).toEqual([
    [
      {
        type: "mark_through",
        target: { channelId: CHANNEL },
        messageId: futureSkewed.id,
      },
      {
        type: "mark_through",
        target: { channelId: CHANNEL },
        messageId: laterArrival.id,
      },
    ],
  ]);
});

test("markTimelineRead bounds a 152-message batch to the 4 newest anchors", async () => {
  const many = Array.from({ length: 152 }, (_, i) =>
    message(peer, CHANNEL, `m-${i}`, 1796742800 + i),
  );
  const h = await setup(many);
  await h.loaded();
  await h.unread.markTimelineRead(
    CHANNEL,
    many.map((m) => m.id),
  );
  expect(
    h.sent[0]?.map((intent) => ("messageId" in intent ? intent.messageId : "")),
  ).toEqual(
    many
      .slice(-4)
      .reverse()
      .map((m) => m.id),
  );
});

test("markTimelineRead always sends the relay row's preview, even behind 4 fast-clock messages", async () => {
  const honestLatest = message(peer, CHANNEL, "honest latest", 1796742805);
  const skewed = Array.from({ length: 4 }, (_, i) =>
    message(peer, CHANNEL, `fast-${i}`, 1796743400 + i),
  );
  const h = await setup(
    [...skewed, honestLatest],
    [conversationRow(CHANNEL, { unread: true, preview: honestLatest.id })],
  );
  await h.loaded();
  await h.unread.markTimelineRead(CHANNEL, [
    ...skewed.map((m) => m.id),
    honestLatest.id,
  ]);
  expect(h.sent[0]).toHaveLength(4);
  expect(
    h.sent[0]?.map((intent) => ("messageId" in intent ? intent.messageId : "")),
  ).toContain(honestLatest.id);
});

test("markTimelineRead leaves a message that becomes a listed thread's root during the save unread", async () => {
  const shown = message(peer, CHANNEL, "shown", 1796742800);
  const arriving = message(peer, CHANNEL, "arriving", 1796742805);
  const h = await setup(
    [shown, arriving],
    [conversationRow(CHANNEL, { unread: true, preview: arriving.id })],
  );
  await h.loaded();
  const before = h.base.inbox();
  const save = h.base.markTimelineRead;
  h.base.markTimelineRead = async (channelId, messageIds) => {
    const item = {
      ...inboxItem(CHANNEL, arriving.id),
      messageIds: [arriving.id],
    };
    h.base.inbox = () => ({ ...before, items: [...before.items, item] });
    return save(channelId, messageIds);
  };
  await h.unread.markTimelineRead(CHANNEL, [shown.id]);
  expect(h.sent).toEqual([
    [
      {
        type: "mark_through",
        target: { channelId: CHANNEL },
        messageId: shown.id,
      },
    ],
  ]);
});

test("Mark all as read on a cold list returns at once, then sends the relay marks once the list loads", async () => {
  const h = await setup();
  expect(h.store.relayStatus).toBe("empty");
  await h.unread.markAllChannelsRead();
  await h.written(1);
  expect(h.sent[0]?.map((intent) => intent.target)).toEqual([
    { channelId: DM },
    { channelId: CHANNEL, rootId: ROOT_B },
  ]);
});

test("a row marked unread while the cold list loads is not swept by Mark all as read", async () => {
  const h = await setup();
  const request = h.relay.host.request;
  let firstReadStarted = () => {};
  const started = new Promise<void>((go) => {
    firstReadStarted = go;
  });
  let releaseFirstRead = () => {};
  const gate = new Promise<void>((go) => {
    releaseFirstRead = go;
  });
  let held = false;
  h.relay.host.request = async (path, body, signal) => {
    if (body === undefined && !held) {
      held = true;
      firstReadStarted();
      await gate;
    }
    return request(path, body, signal);
  };
  await h.unread.markAllChannelsRead();
  await started;
  await h.unread.markUnreadLocal({ kind: "channel", channelId: DM });
  releaseFirstRead();
  await h.written(2);
  expect(h.sent[0]).toEqual([
    { type: "mark_unread", target: { channelId: DM } },
  ]);
  expect(h.sent[1]?.map((intent) => intent.target)).toEqual([
    { channelId: CHANNEL, rootId: ROOT_B },
  ]);
});

test("a cold Mark all as read leaves a row from the click's second unread", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_800_000_000_500);
  const freshDmRow = {
    ...conversationRow(DM, { kind: "dm", unread: true, preview: hex("d") }),
    at: 1_800_000_000,
  };
  const h = await setup(
    [],
    [
      freshDmRow,
      threadRow(ROOT_B, CHANNEL, { unread: true, preview: hex("b") }),
    ],
  );
  await h.unread.markAllChannelsRead();
  await h.written(1);
  expect(h.sent[0]?.map((intent) => intent.target)).toEqual([
    { channelId: CHANNEL, rootId: ROOT_B },
  ]);
});

test("a Mark all as read on a list only hydrated from cache waits for a fresh read", async () => {
  // The cached list shows the DM read; the relay has it unread.
  const savedDm = conversationRow(DM, { kind: "dm", unread: false });
  const h = await setup(
    [],
    [conversationRow(DM, { kind: "dm", unread: true, preview: hex("d") })],
    [],
    { v: 2, marker: "0.9", rows: [savedDm], totals: totals({ dm: 0 }) },
  );
  expect(h.store.snapshot().status).toBe("ready");
  await h.unread.markAllChannelsRead();
  await h.written(1);
  expect(h.sent[0]).toEqual([
    { type: "mark_through", target: { channelId: DM }, messageId: hex("d") },
  ]);
});

test("a Mark all as read clicked while the first read backs off is sent once a retry succeeds", async () => {
  vi.useFakeTimers();
  // The cached list shows yesterday's DM unread; the first read is throttled.
  const savedDm = conversationRow(DM, {
    kind: "dm",
    unread: true,
    preview: hex("d"),
  });
  const h = await setup(
    [],
    [conversationRow(DM, { kind: "dm", unread: true, preview: hex("d") })],
    [],
    { v: 2, marker: "0.9", rows: [savedDm], totals: totals({ dm: 1 }) },
  );
  const request = h.relay.host.request;
  let throttled = false;
  h.relay.host.request = (path, body, signal) => {
    if (body === undefined && !throttled) {
      throttled = true;
      return Promise.resolve(
        new Response("{}", { status: 429, headers: { "retry-after": "5" } }),
      );
    }
    return request(path, body, signal);
  };
  await h.store.sync();
  expect(h.store.isRefreshed).toBe(false);
  await h.unread.markAllChannelsRead();
  expect(h.relay.writes()).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(5_000);
  await h.written(1);
  expect(h.sent[0]).toEqual([
    { type: "mark_through", target: { channelId: DM }, messageId: hex("d") },
  ]);
});

test("a Mark all as read during carryover marks rows NIP-RS shows unread, not every listed row", async () => {
  // 1,200 rows read on the relay and in NIP-RS, plus a DM the relay shows
  // read but NIP-RS still has unread, so carryover will carry it; the click's
  // mark must land after that carry, alongside an earlier held mark.
  const readIds = Array.from(
    { length: 1_200 },
    (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  );
  const h = await setup(
    [],
    [conversationRow(DM, { kind: "dm", unread: false, preview: hex("d") })],
    [],
    {
      v: 2,
      marker: "0.9",
      rows: readIds.map((id) =>
        conversationRow(id, { unread: false, preview: hex("e") }),
      ),
      totals: totals(),
    },
    false,
  );
  const local = h.base.snapshot.bind(h.base);
  const readIdSet = new Set(readIds);
  vi.spyOn(h.base, "snapshot").mockImplementation((target) =>
    readIdSet.has(target.channelId)
      ? { ...local(target), observedCount: 0, attentionCount: 0 }
      : local(target),
  );
  await h.loaded();
  await h.store.send([{ type: "mark_unread", target: { channelId: CHANNEL } }]);
  await h.unread.markAllChannelsRead();
  expect(h.relay.writes()).toHaveLength(0);
  expect(h.store.heldCount).toBe(2);
  h.store.settleCarryover(new Set([`${DM}/`]), h.store.heldCursor - 1);
  await h.written(1);
  expect(h.sent.flat()).toEqual([
    { type: "mark_unread", target: { channelId: CHANNEL } },
    { type: "mark_through", target: { channelId: DM }, messageId: hex("d") },
  ]);
});

test("a channel read during carryover also marks threads NIP-RS shows unread", async () => {
  // The thread row is read on the relay, but NIP-RS has it unread, so a
  // pending carry may make it unread; the channel read must still clear it.
  const h = await setup(
    [],
    [
      conversationRow(CHANNEL, { unread: false }),
      threadRow(ROOT_B, CHANNEL, { unread: false, preview: hex("b") }),
    ],
    [],
    undefined,
    false,
  );
  await h.loaded();
  await h.unread.markChannelRead(CHANNEL);
  h.store.settleCarryover();
  await h.written(1);
  expect(h.sent.flat().map((intent) => intent.target)).toContainEqual({
    channelId: CHANNEL,
    rootId: ROOT_B,
  });
});

test("messages that tag you read together while the row lists unread are not resent once it lists read", async () => {
  const ms = [1, 2, 3].map((n) =>
    message(peer, CHANNEL, `m${n}`, n, [["p", me.pubkey]]),
  );
  const last = ms[2] as RelayEvent;
  const h = await setup(ms, [
    conversationRow(CHANNEL, { unread: true, preview: last.id }),
  ]);
  await h.loaded();
  const ids = ms.map((m) => m.id);
  await h.unread.reading(CHANNEL).observe(ids);
  await vi.waitFor(() => expect(h.store.heldCount).toBe(0));
  await h.unread.markThrough({ kind: "channel", channelId: CHANNEL }, last.id);
  await vi.waitFor(() => expect(h.store.heldCount).toBe(0));
  const before = h.sent.length;
  await h.unread.reading(CHANNEL).observe(ids);
  await vi.waitFor(() => expect(h.store.heldCount).toBe(0));
  expect(h.sent.slice(before)).toEqual([]);
});

test("empty relay conversations disallow Mark as unread until a message or read anchor exists", async () => {
  const SOLO = "11111111-2222-3333-4444-55555555555a";
  const AGENTS_ONLY = "22222222-3333-4444-5555-666666666666";
  const agentMsgId = hex("9");
  const emptyChannel = {
    ...conversationRow(CHANNEL, { unread: false }),
    preview: null,
    read_through: { id: null, at: 1796742805 },
  };
  const emptyDm = {
    ...conversationRow(DM, { kind: "dm", unread: false }),
    preview: null,
    read_through: { id: null, at: 1796742805 },
  };
  const deletedAfterReadSolo = {
    ...conversationRow(SOLO, { kind: "solo", unread: false }),
    preview: null,
    read_through: { id: hex("e"), at: 1796742805 },
  };
  const agentsOnlyChannel = {
    ...conversationRow(AGENTS_ONLY, { unread: false }),
    preview: null,
    read_through: { id: null, at: 1796742805 },
  };
  const h = await setup(
    [],
    [emptyChannel, emptyDm, deletedAfterReadSolo, agentsOnlyChannel],
  );
  const baseSnapshot = h.base.snapshot;
  const localSnapshots = new Map<string, ReturnType<typeof baseSnapshot>>();
  vi.spyOn(h.base, "snapshot").mockImplementation((target) => {
    const key = `${target.kind}:${target.channelId}`;
    const cached = localSnapshots.get(key);
    if (cached) return cached;
    const { latestMessage: _, ...withoutLatest } = baseSnapshot(target);
    const snap =
      target.kind === "channel" && target.channelId === AGENTS_ONLY
        ? {
            ...withoutLatest,
            latestMessage: { id: agentMsgId, createdAt: 1796742805 },
          }
        : withoutLatest;
    localSnapshots.set(key, snap);
    return snap;
  });
  await h.loaded();

  // Empty channel and DM have no preview, read_through.id, or local message:
  // disallow Mark as unread and reject direct calls so no unclearable mark
  // reaches the relay.
  expect(
    h.unread.snapshot({ kind: "channel", channelId: CHANNEL }).canMarkUnread,
  ).toBe(false);
  expect(
    h.unread.snapshot({ kind: "channel", channelId: DM }).canMarkUnread,
  ).toBe(false);
  await expect(
    h.unread.markUnreadLocal({ kind: "channel", channelId: CHANNEL }),
  ).rejects.toThrow(/empty conversation/i);
  expect(h.base.markUnreadLocal).not.toHaveBeenCalled();
  expect(h.sent).toEqual([]);

  // A chat whose messages were deleted after reading keeps readThrough and
  // remains markable and clearable even with no local message, and readThrough
  // takes precedence over a local latestMessage (which can be a thread reply).
  expect(
    h.unread.snapshot({ kind: "channel", channelId: SOLO }).canMarkUnread,
  ).toBeUndefined();
  await h.unread.markUnreadLocal({ kind: "channel", channelId: SOLO });
  await h.unread.markChannelRead(SOLO);
  await h.written(2);
  localSnapshots.set(`channel:${SOLO}`, {
    ...baseSnapshot({ kind: "channel", channelId: SOLO }),
    latestMessage: { id: hex("f"), createdAt: 1796742806 },
  });
  await h.unread.markUnreadLocal({ kind: "channel", channelId: SOLO });
  await h.unread.markChannelRead(SOLO);
  await h.written(4);
  expect(h.sent).toEqual([
    [{ type: "mark_unread", target: { channelId: SOLO } }],
    [
      {
        type: "mark_through",
        target: { channelId: SOLO },
        messageId: hex("e"),
      },
    ],
    [{ type: "mark_unread", target: { channelId: SOLO } }],
    [
      {
        type: "mark_through",
        target: { channelId: SOLO },
        messageId: hex("e"),
      },
    ],
  ]);

  // A chat with only agents-only messages has preview: null on the relay, but
  // a loaded local message still lets mark_through clear it, so it stays markable.
  expect(
    h.unread.snapshot({ kind: "channel", channelId: AGENTS_ONLY })
      .canMarkUnread,
  ).toBeUndefined();
  await h.unread.markUnreadLocal({ kind: "channel", channelId: AGENTS_ONLY });
  await h.unread.markChannelRead(AGENTS_ONLY);
  await h.written(6);
  expect(h.sent.slice(4)).toEqual([
    [{ type: "mark_unread", target: { channelId: AGENTS_ONLY } }],
    [
      {
        type: "mark_through",
        target: { channelId: AGENTS_ONLY },
        messageId: agentMsgId,
      },
    ],
  ]);

  // Once a live message arrives in the empty channel, it becomes markable.
  const first = message(me, CHANNEL, "hello", 1796742810);
  h.store.observe({
    channelId: CHANNEL,
    id: first.id,
    pubkey: me.pubkey,
    createdAt: first.created_at,
    broadcast: false,
    agents: false,
    own: true,
    sentHere: true,
  });
  expect(
    h.unread.snapshot({ kind: "channel", channelId: CHANNEL }).canMarkUnread,
  ).toBeUndefined();
  await h.unread.markUnreadLocal({ kind: "channel", channelId: CHANNEL });
  await h.written(7);
  expect(h.sent[6]).toEqual([
    { type: "mark_unread", target: { channelId: CHANNEL } },
  ]);

  // Shadow mode (`display: "local"`) keeps local NIP-RS marks working on an
  // empty chat without forwarding an unclearable mark_unread to the relay.
  const shadow = createActivityUnread({
    base: h.base,
    store: h.store,
    viewer: me.pubkey,
    event: () => undefined,
    seen: nothingSeen,
    display: "local",
    markChannelsReadThrough: async () => ({ stale: new Set() }),
  });
  const sentBefore = h.sent.length;
  await shadow.markUnreadLocal({ kind: "channel", channelId: DM });
  expect(h.base.markUnreadLocal).toHaveBeenCalledWith({
    kind: "channel",
    channelId: DM,
  });
  expect(h.sent.slice(sentBefore)).toEqual([]);
});

const mentionMsg = (
  text: string,
  at: number,
  opts?: { channel?: string; root?: string; tags?: string[][] },
) =>
  message(peer, opts?.channel ?? CHANNEL, text, at, [
    ...(opts?.root
      ? [
          ["e", opts.root, "", "root"],
          ["e", opts.root, "", "reply"],
        ]
      : []),
    ...(opts?.tags ?? []),
    ["p", me.pubkey],
  ]);

const replyMsg = (root: string, text: string, at: number, tags?: string[][]) =>
  message(peer, CHANNEL, text, at, [
    ["e", root, "", "root"],
    ["e", root, "", "reply"],
    ...(tags ?? []),
  ]);

const mutedThread = (rootId: string, preview: string, channel = CHANNEL) => ({
  ...threadRow(rootId, channel, { unread: false, preview }),
  state: "muted" as const,
});

const hoverMention = (event: RelayEvent, channelId = CHANNEL) => ({
  channelId,
  messageId: event.id,
  authorId: peer.pubkey,
  createdAt: event.created_at,
  preview: event.content,
  previewMentions: { content: event.content, mentions: [] },
});

const hoverThread = (
  rootId: string,
  event: RelayEvent,
  opts?: { unread?: number; participating?: true },
) => ({
  channelId: CHANNEL,
  rootId,
  latestMessageId: event.id,
  authorId: peer.pubkey,
  createdAt: event.created_at,
  preview: event.content,
  previewMentions: { content: event.content, mentions: [] },
  unreadCount: opts?.unread ?? 1,
  ...(opts?.participating ? { participating: true as const } : {}),
  mention: hoverMention(event),
});

function mentionInbox(
  event: RelayEvent,
  opts?: {
    channel?: string;
    root?: string;
    unread?: number;
    manual?: boolean;
    id?: string;
    messageId?: string;
    latest?: string;
    messages?: { event: RelayEvent; mentioned?: boolean }[];
    timeline?: true;
    mention?: InboxItem;
  },
): InboxItem {
  const channelId = opts?.channel ?? CHANNEL;
  const entries = opts?.messages ?? [{ event, mentioned: true }];
  const core = {
    ...inboxItem(channelId, opts?.root),
    ...(opts?.root
      ? {}
      : {
          id: opts?.id ?? `${channelId}:${event.id}`,
          target: {
            kind: "message" as const,
            channelId,
            messageId: opts?.latest ?? event.id,
          },
        }),
    messageId: opts?.messageId ?? event.id,
    latestMessageId: opts?.latest ?? event.id,
    messageIds: entries.map((e) => e.event.id),
    messages: entries.map((e) => ({
      id: e.event.id,
      createdAt: e.event.created_at,
      mentioned: e.mentioned ?? true,
    })),
    mentioned: true,
    ...(opts?.timeline ? { timeline: true as const } : {}),
    createdAt: event.created_at,
    unreadCount: opts?.unread ?? 0,
    manual: opts?.manual ?? false,
  } as InboxItem;
  return { ...core, mention: opts?.mention ?? core } as InboxItem;
}

type MentionHarnessOptions = {
  rows: unknown[];
  mentions?: string[];
  mentionsAfter?: number;
  totals?: Parameters<typeof totals>[0];
  events?: RelayEvent[];
  seq?: Map<string, number>;
  evidenceSeq?: () => number;
  eventsRevision?: () => number;
  now?: () => number;
  postWriteSyncDebounceMs?: number;
  seenIds?: Set<string>;
  projection?: NonNullable<
    Parameters<typeof createActivityUnread>[0]["projection"]
  >;
  inbox: InboxItem[] | (() => InboxItem[]);
  rowInbox?: () => InboxItem[];
  activity?: {
    items?: ReturnType<typeof hoverThread>[];
    mentions?: ReturnType<typeof hoverMention>[];
  };
  read?: Record<string, unknown>;
  writes?: unknown[];
  request?: (
    base: ReturnType<typeof scriptedRelay>["host"]["request"],
  ) => ReturnType<typeof scriptedRelay>["host"]["request"];
  configureBase?: (base: ReturnType<typeof nipRs>) => void;
};

async function mentionHarness(opts: MentionHarnessOptions) {
  const relay = scriptedRelay();
  relay.read(opts.read ?? { rows: [], totals: null, marker: "1.1" });
  for (const w of opts.writes ?? []) relay.write(w);
  if (opts.request) relay.host.request = opts.request(relay.host.request);
  const mentions = opts.mentions ?? [];
  const storage = memoryStorage({
    v: 2,
    marker: "1.0",
    rows: opts.rows,
    totals: totals(opts.totals ?? { mention: mentions.length }),
    mentions,
    ...(opts.mentionsAfter === undefined
      ? {}
      : { mentionsAfter: opts.mentionsAfter }),
  });
  const store = createTestStore({
    host: relay.host,
    storage,
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.evidenceSeq ? { evidenceSeq: opts.evidenceSeq } : {}),
    ...(opts.postWriteSyncDebounceMs !== undefined
      ? { postWriteSyncDebounceMs: opts.postWriteSyncDebounceMs }
      : {}),
    carried: true,
    nipRsSettled: true,
  });
  store.settleCarryover();
  const base = nipRs();
  (
    base as unknown as { markMessageRead: ReturnType<typeof vi.fn> }
  ).markMessageRead = vi.fn(async () => ({
    operationId: "op",
    durability: "saved" as const,
    sync: "pending" as const,
  }));
  const inboxOpt = opts.inbox;
  const getInbox: () => InboxItem[] =
    typeof inboxOpt === "function" ? inboxOpt : () => inboxOpt;
  vi.spyOn(base, "inbox").mockImplementation(() => ({
    status: "ready",
    freshness: "observed",
    items: getInbox(),
  }));
  if (opts.rowInbox) {
    const getRowInbox = opts.rowInbox;
    (base as unknown as { rowInbox: () => InboxSnapshot }).rowInbox = () => ({
      status: "ready",
      freshness: "observed",
      items: getRowInbox(),
    });
  }
  if (opts.activity) {
    vi.spyOn(base, "activity").mockReturnValue({
      channelId: CHANNEL,
      coverage: "observed",
      freshness: "observed",
      items: opts.activity.items ?? [],
      mentions: opts.activity.mentions ?? [],
    });
  }
  opts.configureBase?.(base);
  const byId = new Map((opts.events ?? []).map((e) => [e.id, e]));
  const unread = createActivityUnread({
    base,
    store,
    viewer: me.pubkey,
    event: (id) => byId.get(id),
    ...(opts.seq ? { eventSeq: (id) => opts.seq?.get(id) } : {}),
    ...(opts.evidenceSeq ? { evidenceSeq: opts.evidenceSeq } : {}),
    ...(opts.eventsRevision ? { eventsRevision: opts.eventsRevision } : {}),
    ...(opts.projection ? { projection: opts.projection } : {}),
    seen: opts.seenIds
      ? {
          has: (_channelId, messageId) => opts.seenIds?.has(messageId) ?? false,
          marked: () => false,
          revision: () => opts.seenIds?.size ?? 0,
          subscribe: () => () => {},
        }
      : nothingSeen,
    markChannelsReadThrough: noBatch,
  });
  await store.sync();
  return { relay, store, storage, base, byId, unread };
}

test("unread_mentions drives top-level and muted-thread mentions in Activity, rowInbox, and channel activity", async () => {
  const topMention = mentionMsg("hey @me", 2000);
  const mutedThreadReply = mentionMsg("ping @me", 2010, { root: ROOT_A });
  const seenIds = new Set<string>();
  const items = [
    mentionInbox(topMention),
    mentionInbox(mutedThreadReply, { root: ROOT_A }),
  ];
  const { unread } = await mentionHarness({
    rows: [
      conversationRow(CHANNEL, { unread: true, preview: hex("9") }),
      mutedThread(ROOT_A, mutedThreadReply.id),
    ],
    totals: { channel: 1, mention: 2 },
    mentions: [topMention.id, mutedThreadReply.id],
    mentionsAfter: 1000,
    events: [topMention, mutedThreadReply],
    seenIds,
    writes: [applied(1), applied(1)],
    inbox: items,
    rowInbox: () => items,
    activity: {},
  });

  // Both top-level mention and muted-thread mention turn unread (including item.mention).
  const shown = unread.inbox().items;
  expect(shown.map((item) => item.unreadCount)).toEqual([1, 1]);
  expect(shown.map((item) => item.mention?.unreadCount)).toEqual([1, 1]);
  expect(unread.rowInbox().items.map((item) => item.unreadCount)).toEqual([
    1, 1,
  ]);
  expect(unread.activity(CHANNEL).mentions?.map((m) => m.messageId)).toEqual([
    topMention.id,
  ]);
  expect(unread.activity(CHANNEL).items?.map((t) => t.rootId)).toEqual([
    ROOT_A,
  ]);

  // Seeing the top-level mention quiets rowInbox without clearing Activity.
  seenIds.add(topMention.id);
  expect(unread.rowInbox().items[0]?.unreadCount).toBe(0);
  expect(unread.inbox().items[0]?.unreadCount).toBe(1);

  // Marking the muted thread read clears its mention optimistically before since returns.
  await unread.markThrough(
    { kind: "thread", channelId: CHANNEL, rootId: ROOT_A },
    mutedThreadReply.id,
  );
  expect(unread.inbox().items[1]?.unreadCount).toBe(0);
  expect(unread.inbox().items[1]?.mention?.unreadCount).toBe(0);

  // Marking the top-level mention read clears it optimistically before since returns.
  await unread.markMessageRead(CHANNEL, topMention.id);
  expect(unread.inbox().items[0]?.unreadCount).toBe(0);
  expect(unread.inbox().items[0]?.mention?.unreadCount).toBe(0);
});

test("a promoted mention keeps that its thread root is unknown, so it never opens as top-level", async () => {
  const reply = mentionMsg("unplaced reply @me", 2000, { root: ROOT_A });
  const { unread } = await mentionHarness({
    rows: [conversationRow(CHANNEL, { unread: true, preview: hex("9") })],
    mentions: [reply.id],
    mentionsAfter: 1000,
    events: [reply],
    inbox: [{ ...mentionInbox(reply), rootUnknown: true }],
    activity: {},
  });
  expect(unread.activity(CHANNEL).mentions).toEqual([
    expect.objectContaining({ messageId: reply.id, rootUnknown: true }),
  ]);
});

test("unread_mentions clears mentions read on another device in muted or busy channels while sparing mentions outside after", async () => {
  const readRecent = mentionMsg("recent @me", 2000);
  const oldUnknown = mentionMsg("old @me", 1500);
  const stillUnread = mentionMsg("active @me", 2100);
  const all = [readRecent, oldUnknown, stillUnread];
  const { unread } = await mentionHarness({
    rows: [
      conversationRow(CHANNEL, {
        unread: false,
        muted: true,
        preview: hex("9"),
      }),
    ],
    mentions: [stillUnread.id],
    mentionsAfter: 1000,
    events: all,
    inbox: all.map((e) => mentionInbox(e, { unread: 1 })),
    activity: { mentions: all.map((e) => hoverMention(e)) },
  });

  // `readRecent` (2000 > 1000 + 900) is absent from `mentions` -> cleared.
  // `oldUnknown` (1500 <= 1000 + 900) is outside clock-skewed `after` -> kept.
  // `stillUnread` is named in `mentions` -> kept.
  expect(unread.inbox().items.map((item) => item.unreadCount)).toEqual([
    0, 1, 1,
  ]);
  expect(unread.inbox().items.map((item) => item.mention?.unreadCount)).toEqual(
    [0, 1, 1],
  );
  expect(unread.activity(CHANNEL).mentions?.map((m) => m.messageId)).toEqual([
    oldUnknown.id,
    stillUnread.id,
  ]);
});

test("absence from unread_mentions spares kind 40008 mentions (including behind a newer read kind 9 in a muted thread) and clears muted mention-only threads in Activity and hover", async () => {
  const diffMention = signed(peer, {
    kind: 40008,
    created_at: 2000,
    content: "diff @me",
    tags: [
      ["h", CHANNEL],
      ["p", me.pubkey],
    ],
  });
  const mutedReply = mentionMsg("muted ping @me", 2010, { root: ROOT_A });
  const threadDiff = signed(peer, {
    kind: 40008,
    created_at: 2000,
    content: "thread diff @me",
    tags: [
      ["h", CHANNEL],
      ["e", ROOT_B, "", "root"],
      ["e", ROOT_B, "", "reply"],
      ["p", me.pubkey],
    ],
  });
  const newerRead = mentionMsg("read @me", 2010, { root: ROOT_B });
  const { unread } = await mentionHarness({
    rows: [
      conversationRow(CHANNEL, {
        unread: false,
        muted: true,
        preview: hex("9"),
      }),
      mutedThread(ROOT_A, mutedReply.id),
      mutedThread(ROOT_B, newerRead.id),
    ],
    mentionsAfter: 1000,
    events: [diffMention, mutedReply, threadDiff, newerRead],
    inbox: [
      mentionInbox(diffMention, { unread: 1 }),
      mentionInbox(mutedReply, { root: ROOT_A, unread: 1 }),
      mentionInbox(newerRead, {
        root: ROOT_B,
        messageId: threadDiff.id,
        latest: newerRead.id,
        messages: [{ event: threadDiff }, { event: newerRead }],
        unread: 2,
      }),
    ],
    activity: {
      items: [
        hoverThread(ROOT_A, mutedReply),
        hoverThread(ROOT_B, newerRead, { unread: 2 }),
      ],
      mentions: [hoverMention(diffMention)],
    },
  });

  // Kind 40008 top-level and mixed-thread mentions stay unread; muted kind-9-only thread clears.
  expect(unread.inbox().items.map((item) => item.unreadCount)).toEqual([
    1, 0, 2,
  ]);
  expect(unread.inbox().items.map((item) => item.mention?.unreadCount)).toEqual(
    [1, 0, 2],
  );
  expect(unread.activity(CHANNEL).items?.map((item) => item.rootId)).toEqual([
    ROOT_B,
  ]);
  expect(unread.activity(CHANNEL).mentions?.map((m) => m.messageId)).toEqual([
    diffMention.id,
  ]);
});

test("muted thread mention clearance preserves explicit thread marks and participating threads while clearing item.mention", async () => {
  const markedReply = mentionMsg("marked ping @me", 2010, { root: ROOT_A });
  const participatingReply = mentionMsg("own-thread ping @me", 2020, {
    root: ROOT_B,
  });
  const { unread } = await mentionHarness({
    rows: [
      mutedThread(ROOT_A, markedReply.id),
      mutedThread(ROOT_B, participatingReply.id),
    ],
    mentionsAfter: 1000,
    events: [markedReply, participatingReply],
    inbox: [
      mentionInbox(markedReply, {
        root: ROOT_A,
        unread: 0,
        manual: true,
        mention: mentionInbox(markedReply, {
          root: ROOT_A,
          unread: 1,
          manual: true,
        }),
      }),
      mentionInbox(participatingReply, { root: ROOT_B, unread: 1 }),
    ],
    activity: {
      items: [
        hoverThread(ROOT_A, markedReply),
        hoverThread(ROOT_B, participatingReply, { participating: true }),
      ],
    },
    configureBase: (base) => {
      vi.spyOn(base, "snapshot").mockImplementation((target) => ({
        target,
        observedCount: 0,
        attentionCount: 0,
        coverage: "observed",
        freshness: "observed",
        manual:
          target.kind === "thread" && target.rootId === ROOT_A
            ? "local-only"
            : "none",
      }));
      (
        base as unknown as {
          following: (channelId: string, rootId: string) => boolean;
        }
      ).following = (_channelId, rootId) => rootId === ROOT_B;
    },
  });

  const [markedItem, participatingItem] = unread.inbox().items;
  expect(markedItem?.manual).toBe(true);
  expect(participatingItem?.unreadCount).toBe(1);
  // Mention projections still clear on both.
  expect(markedItem?.mention?.unreadCount).toBe(0);
  expect(markedItem?.mention?.manual).toBe(false);
  expect(participatingItem?.mention?.unreadCount).toBe(0);
  // Hover preserves both the thread-marked row and the participating row.
  expect(unread.activity(CHANNEL).items?.map((item) => item.rootId)).toEqual([
    ROOT_A,
    ROOT_B,
  ]);
});

test("sequence coverage clears same-second/fast-clock stamped mentions while readAt-900s protects slow-clock HTTP mentions", async () => {
  const readAtSec = 5_000;
  const coveredSameSecond = mentionMsg("same-sec @me", readAtSec);
  const coveredFastClock = mentionMsg("fast-clock @me", readAtSec + 3);
  const unstampedSlowClock = mentionMsg("http slow-clock @me", readAtSec - 5);
  const unstampedOldHistory = mentionMsg(
    "http old history @me",
    readAtSec - 1_000,
  );
  const stampedUncoveredSlow = mentionMsg(
    "stamped slow-clock @me",
    readAtSec - 5,
  );
  const stampedUncoveredOld = mentionMsg(
    "stamped old history @me",
    readAtSec - 1_000,
  );
  const events = [
    coveredSameSecond,
    coveredFastClock,
    unstampedSlowClock,
    unstampedOldHistory,
    stampedUncoveredSlow,
    stampedUncoveredOld,
  ];
  const row = conversationRow(CHANNEL, { unread: false, muted: true });
  const { unread } = await mentionHarness({
    rows: [row],
    read: {
      rows: [row],
      totals: totals({ mention: 0 }),
      unread_mentions: { ids: [], after: 1_000 },
      marker: "1.1",
    },
    now: () => readAtSec * 1_000,
    evidenceSeq: () => 2,
    events,
    seq: new Map([
      [coveredSameSecond.id, 1],
      [coveredFastClock.id, 2],
      [stampedUncoveredSlow.id, 3],
      [stampedUncoveredOld.id, 4],
    ]),
    inbox: events.map((e) => mentionInbox(e, { unread: 1 })),
  });

  // Covered stamped mentions clear (+0s / +3s); uncovered slow-clock mentions
  // (-5s, stamped or unstamped) stay unread; older history (-1000s) clears.
  expect(unread.inbox().items.map((item) => item.unreadCount)).toEqual([
    0, 0, 1, 0, 1, 0,
  ]);
});

test("unread thread row from an untagged reply does not promote an already-read mention projection", async () => {
  const readMention = mentionMsg("old ping @me", 2_000, { root: ROOT_A });
  const untaggedReply = replyMsg(ROOT_A, "later reply", 2_010);
  const { unread } = await mentionHarness({
    rows: [
      threadRow(ROOT_A, CHANNEL, { unread: true, preview: untaggedReply.id }),
    ],
    totals: { thread: 1, mention: 0 },
    mentionsAfter: 1_000,
    events: [readMention, untaggedReply],
    inbox: [
      mentionInbox(untaggedReply, {
        root: ROOT_A,
        messages: [
          { event: readMention, mentioned: true },
          { event: untaggedReply, mentioned: false },
        ],
        mention: mentionInbox(readMention, { root: ROOT_A }),
      }),
    ],
  });

  // Parent thread turns unread from its unread thread row, while its already-read
  // mention projection stays read (not promoted by the enclosing thread row).
  const [item] = unread.inbox().items;
  expect(item?.unreadCount).toBe(1);
  expect(item?.mention?.unreadCount).toBe(0);
});

test("marking an unmuted channel read keeps its read mention clear if another post relights the row before since settles", async () => {
  const oldMention = mentionMsg("old ping @me", 2_000);
  const followUp = message(peer, CHANNEL, "non-mention post", 2_010);
  const { store, unread } = await mentionHarness({
    rows: [
      conversationRow(CHANNEL, {
        unread: true,
        preview: oldMention.id,
        createdAt: 2_000,
      }),
    ],
    totals: { channel: 1, mention: 1 },
    mentions: [oldMention.id],
    mentionsAfter: 1_000,
    postWriteSyncDebounceMs: 10_000,
    writes: [applied(1)],
    events: [oldMention, followUp],
    inbox: [mentionInbox(oldMention)],
  });

  // Mark the unmuted channel read through `oldMention`.
  await unread.markThrough(
    { kind: "channel", channelId: CHANNEL },
    oldMention.id,
  );
  expect(unread.inbox().items[0]?.unreadCount).toBe(0);

  // Before post-write `since` lands, a non-mention arrives and relights the row.
  store.observe({
    channelId: CHANNEL,
    id: followUp.id,
    pubkey: peer.pubkey,
    createdAt: 2_010,
    broadcast: false,
    agents: false,
    own: false,
  });
  // `oldMention` stays cleared via `clearedMentions` instead of bouncing back unread.
  expect(unread.inbox().items[0]?.unreadCount).toBe(0);
  expect(unread.inbox().items[0]?.mention?.unreadCount).toBe(0);
});

test("named unread_mentions win over a read channel row when a newer broadcast was read in its thread", async () => {
  const olderMention = mentionMsg("older top-level @me", 2_000);
  const { relay, unread } = await mentionHarness({
    rows: [
      // Channel row is read (e.g. newer broadcast reply read in its thread),
      // while `unread_mentions` still names `olderMention`.
      conversationRow(CHANNEL, { unread: false, preview: hex("9") }),
    ],
    mentions: [olderMention.id],
    mentionsAfter: 1_000,
    events: [olderMention],
    inbox: [mentionInbox(olderMention, { unread: 1 })],
    activity: { mentions: [hoverMention(olderMention)] },
  });

  // Named mention stays unread in Activity and hover even though the channel row is read.
  expect(unread.inbox().items[0]?.unreadCount).toBe(1);
  expect(unread.inbox().items[0]?.mention?.unreadCount).toBe(1);
  expect(unread.activity(CHANNEL).mentions?.map((m) => m.messageId)).toEqual([
    olderMention.id,
  ]);

  // Mark all as read sweeps the read channel row too because it holds a named mention.
  relay.write(applied(1));
  await unread.markAllChannelsRead();
  await vi.waitFor(() => expect(relay.writes()).toHaveLength(1));
  expect(relay.writes()[0]?.body).toEqual({
    intents: [
      {
        type: "mark_through",
        target: { channel_id: CHANNEL },
        message_id: hex("9"),
      },
    ],
  });
  expect(unread.inbox().items[0]?.unreadCount).toBe(0);
  expect(unread.inbox().items[0]?.mention?.unreadCount).toBe(0);
});

test("multi-anchor timeline read keeps all covered mentions clear while any anchor is pending, and channel broadcast anchor does not clear its thread mention", async () => {
  const SOLO = "6c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f";
  const m1 = mentionMsg("first @me", 2_000, { channel: SOLO });
  const m2 = mentionMsg("second @me", 2_010, { channel: SOLO });
  const broadcastMention = mentionMsg("broadcast @me", 2_020, {
    root: ROOT_A,
    tags: [["broadcast", "1"]],
  });
  const { relay, unread } = await mentionHarness({
    rows: [
      conversationRow(SOLO, {
        kind: "solo",
        unread: false,
        muted: true,
        preview: m2.id,
      }),
      conversationRow(CHANNEL, { unread: true, preview: broadcastMention.id }),
      threadRow(ROOT_A, CHANNEL, {
        unread: true,
        preview: broadcastMention.id,
      }),
    ],
    totals: { channel: 1, thread: 1, mention: 3 },
    mentions: [m2.id, m1.id, broadcastMention.id],
    mentionsAfter: 1_000,
    postWriteSyncDebounceMs: 10_000,
    writes: [{ outcomes: ["applied", "blocked"], rows: [] }, applied(1)],
    events: [m1, m2, broadcastMention],
    inbox: [
      mentionInbox(m2, {
        channel: SOLO,
        id: `${SOLO}:timeline`,
        messageId: m1.id,
        latest: m2.id,
        messages: [{ event: m1 }, { event: m2 }],
        timeline: true,
      }),
      mentionInbox(broadcastMention, { root: ROOT_A }),
    ],
  });

  // Multi-anchor timeline read sends [m2, m1]; even though m1's anchor is
  // blocked, m2's applied anchor keeps both mentions clear until post-write since.
  await unread.markTimelineRead(SOLO, [m1.id, m2.id]);
  await vi.waitFor(() => expect(relay.writes()).toHaveLength(1));
  expect(unread.inbox().items[0]?.unreadCount).toBe(0);
  expect(unread.inbox().items[0]?.mention?.unreadCount).toBe(0);

  // Reading CHANNEL's timeline through `broadcastMention` must NOT clear the
  // thread-scoped mention in ROOT_A.
  await unread.markThrough(
    { kind: "channel", channelId: CHANNEL },
    broadcastMention.id,
  );
  expect(unread.inbox().items[1]?.mention?.unreadCount).toBe(1);
});

test("promoting a mention projection retargets messageId, navigation scope, and preview to the unread mention instead of a newer read mention", async () => {
  const olderMention = mentionMsg("older @me", 2_000, { root: ROOT_A });
  const newerMention = mentionMsg("newer @me", 2_010, { root: ROOT_A });
  const dmOlder = mentionMsg("dm older @me", 2_000, {
    channel: DM,
    root: ROOT_A,
  });
  const dmNewer = mentionMsg("dm newer @me", 2_010, {
    channel: DM,
    root: ROOT_B,
  });
  const dmCore = {
    ...inboxItem(DM),
    messageId: dmNewer.id,
    latestMessageId: dmNewer.id,
    messageIds: [dmOlder.id, dmNewer.id],
    messages: [
      { id: dmOlder.id, createdAt: 2_000, mentioned: true },
      { id: dmNewer.id, createdAt: 2_010, mentioned: true },
    ],
    rootId: ROOT_B,
    threadOnly: true as const,
    mentioned: true,
    createdAt: 2_010,
    unreadCount: 0,
    manual: false,
  } as InboxItem;
  const byEvent = new Map<string, { event: RelayEvent; rootId: string }>([
    [olderMention.id, { event: olderMention, rootId: ROOT_A }],
    [newerMention.id, { event: newerMention, rootId: ROOT_A }],
    [dmOlder.id, { event: dmOlder, rootId: ROOT_A }],
    [dmNewer.id, { event: dmNewer, rootId: ROOT_B }],
  ]);
  const { relay, store, unread } = await mentionHarness({
    rows: [
      mutedThread(ROOT_A, newerMention.id),
      conversationRow(DM, {
        kind: "dm",
        unread: false,
        muted: true,
        preview: dmNewer.id,
      }),
    ],
    mentions: [olderMention.id, dmOlder.id],
    mentionsAfter: 1_000,
    events: [olderMention, newerMention, dmOlder, dmNewer],
    projection: (_channelId, id) => {
      const entry = byEvent.get(id);
      if (!entry) return;
      return {
        rootId: entry.rootId,
        reply: true,
        authorId: entry.event.pubkey,
        workflowOwnerId: undefined,
        preview: entry.event.content,
        previewMessageId: entry.event.id,
        previewMentions: { content: entry.event.content, mentions: [] },
        createdAt: entry.event.created_at,
      };
    },
    inbox: [
      mentionInbox(newerMention, {
        root: ROOT_A,
        messages: [{ event: olderMention }, { event: newerMention }],
      }),
      { ...dmCore, mention: dmCore },
    ],
    activity: {},
  });

  const [item, dmItem] = unread.inbox().items;
  expect(item?.unreadCount).toBe(1);
  expect(item?.messageId).toBe(olderMention.id);
  expect(item?.mention?.unreadCount).toBe(1);
  expect(item?.mention?.messageId).toBe(olderMention.id);
  // Promoted muted DM retargets messageId, rootId, threadOnly, and preview to dmOlder's thread.
  expect(dmItem?.unreadCount).toBe(1);
  expect(dmItem?.messageId).toBe(dmOlder.id);
  expect(dmItem?.rootId).toBe(ROOT_A);
  expect(dmItem?.threadOnly).toBe(true);
  expect(dmItem?.preview).toBe("dm older @me");
  expect(dmItem?.mention?.rootId).toBe(ROOT_A);
  expect(dmItem?.mention?.threadOnly).toBe(true);
  // Naming mentions from both DM threads strips stale threadOnly so clicking opens the DM.
  relay.read({
    rows: [],
    totals: totals({ mention: 3 }),
    unread_mentions: {
      ids: [olderMention.id, dmOlder.id, dmNewer.id],
      after: 1_000,
    },
    marker: "1.2",
  });
  await store.sync();
  expect(unread.inbox().items[1]?.threadOnly).toBeUndefined();
  expect(unread.inbox().items[1]?.rootId).toBe(ROOT_A);
  // Promoted hover thread mention and outer row preview both retarget to olderMention.
  const [hover] = unread.activity(CHANNEL).items ?? [];
  expect(hover?.mention?.messageId).toBe(olderMention.id);
  expect(hover?.mention?.preview).toBe("older @me");
  expect(hover?.preview).toBe("older @me");
  expect(hover?.latestMessageId).toBe(olderMention.id);
});

test("marking a channel read keeps an unheld named mention clear when loaded before the write settles and keeps a mention arriving during the save unread", async () => {
  const unheldMentionA = mentionMsg("older unheld @me", 2_000);
  const previewB = message(peer, CHANNEL, "latest post", 2_010);
  const arrivedDuringSaveC = mentionMsg("late slow-clock @me", 1_990);
  let seq = 1;
  let rev = 1;
  const seqById = new Map<string, number>([[previewB.id, 1]]);
  let releaseSave: (() => void) | undefined;
  let items: InboxItem[] = [];
  const { store, byId, unread } = await mentionHarness({
    rows: [
      conversationRow(CHANNEL, {
        unread: true,
        preview: previewB.id,
        createdAt: 2_010,
      }),
    ],
    totals: { channel: 1, mention: 1 },
    mentions: [unheldMentionA.id],
    mentionsAfter: 1_000,
    now: () => 2_010_000,
    evidenceSeq: () => seq,
    eventsRevision: () => rev,
    postWriteSyncDebounceMs: 10_000,
    events: [previewB],
    seq: seqById,
    request: (base) => async (path, body, signal) =>
      body !== undefined
        ? new Response(null, { status: 503 })
        : base(path, body, signal),
    configureBase: (base) => {
      vi.spyOn(base, "markChannelRead").mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseSave = () =>
              resolve({
                operationId: "op",
                durability: "saved",
                sync: "pending",
              });
          }),
      );
    },
    inbox: () => items,
  });

  // Click Mark channel read while `unheldMentionA` is still unloaded.
  const marking = unread.markChannelRead(CHANNEL);
  await vi.waitFor(() => expect(releaseSave).toBeDefined());

  // During the async local save, a slow-clock mention C arrives (`seq = 2 > 1`).
  seq = 2;
  byId.set(arrivedDuringSaveC.id, arrivedDuringSaveC);
  seqById.set(arrivedDuringSaveC.id, seq);
  rev++;

  // Finish the local save (write gets 503, so `pendingThrough` stays active).
  releaseSave?.();
  await marking;

  // Before the write settles, history loads `unheldMentionA` (`rev` increments),
  // and a live post relights the channel row. `A` stays read (it was named at
  // the click) while `C` stays unread (it arrived during the save).
  seq = 3;
  byId.set(unheldMentionA.id, unheldMentionA);
  seqById.set(unheldMentionA.id, seq);
  rev++;
  items = [
    mentionInbox(unheldMentionA, { unread: 0 }),
    mentionInbox(arrivedDuringSaveC, { unread: 1 }),
  ];
  store.observe({
    channelId: CHANNEL,
    id: arrivedDuringSaveC.id,
    pubkey: peer.pubkey,
    createdAt: arrivedDuringSaveC.created_at,
    broadcast: false,
    agents: false,
    own: false,
    mentionsViewer: true,
  });

  const shown = unread.inbox().items;
  expect(shown[0]?.unreadCount).toBe(0);
  expect(shown[1]?.unreadCount).toBe(1);
});

test("automatic catchUp captures preview before save, partial markThrough uses newest-first mention order, and blocked newest Solo anchor leaves newer mention unread", async () => {
  vi.useFakeTimers();
  const SOLO = "6c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f";
  const MUTED_CH = "7d4e5f6a-7b8c-4d9e-af01-2b3c4d5e6f70";
  const mentionA = mentionMsg("older @me", 2_000);
  const previewB = message(peer, CHANNEL, "latest post B", 2_010);
  const arrivalC = mentionMsg("arrival C @me", 2_015);
  const mutedOldest = mentionMsg("muted oldest @me", 2_000, {
    channel: MUTED_CH,
  });
  const mutedMid = mentionMsg("muted mid @me", 2_005, { channel: MUTED_CH });
  const mutedNewest = mentionMsg("muted newest @me", 2_010, {
    channel: MUTED_CH,
  });
  const soloM1 = mentionMsg("solo older @me", 2_000, { channel: SOLO });
  const soloM2 = mentionMsg("solo newer @me", 2_010, { channel: SOLO });
  let soloWritten = false;
  let seq = 2;
  let releaseCatchUp: (() => void) | undefined;
  const seqById = new Map<string, number>(
    [
      mentionA,
      previewB,
      mutedOldest,
      mutedMid,
      mutedNewest,
      soloM1,
      soloM2,
    ].map((e) => [e.id, 1]),
  );
  let items: InboxItem[] = [
    mentionInbox(mentionA),
    mentionInbox(mutedOldest, { channel: MUTED_CH }),
    mentionInbox(mutedMid, { channel: MUTED_CH }),
    mentionInbox(mutedNewest, { channel: MUTED_CH }),
    mentionInbox(soloM1, { channel: SOLO }),
    mentionInbox(soloM2, { channel: SOLO }),
  ];
  const { store, unread } = await mentionHarness({
    rows: [
      conversationRow(CHANNEL, {
        unread: true,
        preview: previewB.id,
        createdAt: 2_010,
      }),
      conversationRow(MUTED_CH, {
        unread: false,
        muted: true,
        preview: mutedNewest.id,
        createdAt: 2_010,
      }),
      conversationRow(SOLO, {
        kind: "solo",
        unread: false,
        muted: true,
        preview: soloM2.id,
        createdAt: 2_010,
      }),
    ],
    totals: { channel: 1, mention: 6 },
    // Newest-first relay order: mutedNewest (0) -> mutedMid (1) -> mutedOldest (2); soloM2 -> soloM1.
    mentions: [
      mutedNewest.id,
      mutedMid.id,
      mutedOldest.id,
      mentionA.id,
      soloM2.id,
      soloM1.id,
    ],
    mentionsAfter: 1_000,
    now: () => 2_015_000,
    evidenceSeq: () => seq,
    postWriteSyncDebounceMs: 10_000,
    events: [
      mentionA,
      previewB,
      arrivalC,
      mutedOldest,
      mutedMid,
      mutedNewest,
      soloM1,
      soloM2,
    ],
    seq: seqById,
    // catchUp write retries on 503; partial markThrough applies; Solo write blocks m2 and applies m1.
    request: (base) => async (path, body, signal) => {
      if (body === undefined) return base(path, body, signal);
      const list = (
        body as {
          intents: { target: { channel_id: string }; message_id?: string }[];
        }
      ).intents;
      if (list.every((intent) => intent.target.channel_id === CHANNEL))
        return new Response(null, { status: 503 });
      if (list.some((intent) => intent.target.channel_id === SOLO))
        soloWritten = true;
      return Response.json({
        outcomes: list.map((intent) =>
          intent.message_id === soloM2.id ? "blocked" : "applied",
        ),
        rows: [],
      });
    },
    configureBase: (base) => {
      vi.spyOn(base, "reading").mockReturnValue({
        view() {},
        observe: async () => [],
        catchUp: () =>
          new Promise<boolean>((resolve) => {
            releaseCatchUp = () => resolve(true);
          }),
        dispose() {},
      });
    },
    inbox: () => items,
  });

  // 1. Automatic catchUp through previewB while arrivalC lands DURING the save.
  const reader = unread.reading(CHANNEL);
  reader.view([previewB.id], () => true);
  const catchingUp = reader.catchUp(previewB.id);
  await vi.waitFor(() => expect(releaseCatchUp).toBeDefined());

  // arrivalC updates the row preview from previewB -> arrivalC during save.
  seq = 3;
  seqById.set(arrivalC.id, seq);
  store.observe({
    channelId: CHANNEL,
    id: arrivalC.id,
    pubkey: peer.pubkey,
    createdAt: arrivalC.created_at,
    broadcast: false,
    agents: false,
    own: false,
    mentionsViewer: true,
  });
  items = [...items, mentionInbox(arrivalC, { unread: 1 })];
  releaseCatchUp?.();
  await catchingUp;
  reader.dispose();

  // mentionA stays cleared (previewB was captured before save), while arrivalC stays unread.
  expect(unread.inbox().items[0]?.unreadCount).toBe(0);
  expect(unread.inbox().items[6]?.unreadCount).toBe(1);

  // 2. Partial markThrough through mutedMid (not the preview mutedNewest)
  // uses newest-first order to cover mutedMid & mutedOldest while leaving mutedNewest unread.
  await unread.markThrough(
    { kind: "channel", channelId: MUTED_CH },
    mutedMid.id,
  );
  expect(unread.inbox().items[1]?.unreadCount).toBe(0);
  expect(unread.inbox().items[2]?.unreadCount).toBe(0);
  expect(unread.inbox().items[3]?.unreadCount).toBe(1);

  // 3. Solo timeline read sends [soloM2 (blocked), soloM1 (applied)]:
  // soloM1 stays clear while soloM2 (whose anchor was blocked) comes back unread.
  await unread.markTimelineRead(SOLO, [soloM1.id, soloM2.id]);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(soloWritten).toBe(true);
  expect(unread.inbox().items[4]?.unreadCount).toBe(0);
  expect(unread.inbox().items[5]?.unreadCount).toBe(1);
});

test("top-level thread root mentions stay out of hover threads, and non-preview untagged anchors cover older named mentions", async () => {
  const rootMention = mentionMsg("root @me", 2_000);
  const threadReply = replyMsg(rootMention.id, "reply", 2_010);
  const olderThreadMention = mentionMsg("old thread @me", 2_000, {
    root: ROOT_B,
  });
  const untaggedAnchor = replyMsg(ROOT_B, "untagged reply", 2_010);
  const unseenPreview = replyMsg(ROOT_B, "newer unseen reply", 2_020);
  const { unread } = await mentionHarness({
    rows: [
      conversationRow(CHANNEL, { unread: false, muted: true }),
      threadRow(rootMention.id, CHANNEL, {
        unread: false,
        preview: threadReply.id,
      }),
      mutedThread(ROOT_B, unseenPreview.id),
    ],
    mentions: [rootMention.id, olderThreadMention.id],
    mentionsAfter: 1_000,
    now: () => 5_000_000,
    postWriteSyncDebounceMs: 10_000,
    writes: [applied(1)],
    events: [
      rootMention,
      threadReply,
      olderThreadMention,
      untaggedAnchor,
      unseenPreview,
    ],
    inbox: [
      mentionInbox(threadReply, {
        root: rootMention.id,
        messages: [
          { event: rootMention, mentioned: true },
          { event: threadReply, mentioned: false },
        ],
        mention: mentionInbox(rootMention, { root: rootMention.id }),
      }),
      mentionInbox(untaggedAnchor, {
        root: ROOT_B,
        messages: [
          { event: olderThreadMention, mentioned: true },
          { event: untaggedAnchor, mentioned: false },
        ],
        mention: mentionInbox(olderThreadMention, { root: ROOT_B }),
      }),
    ],
    activity: {},
  });

  // 1. Top-level `rootMention` does NOT promote `rootMention.id` as a thread in
  // hover `activity.items`, instead appearing in top-level `activity.mentions`,
  // whereas reply `olderThreadMention` promotes `ROOT_B`.
  expect(unread.activity(CHANNEL).items?.map((t) => t.rootId)).toEqual([
    ROOT_B,
  ]);
  expect(unread.activity(CHANNEL).mentions?.map((m) => m.messageId)).toEqual([
    rootMention.id,
  ]);

  // 2. Marking ROOT_B read through untagged reply `untaggedAnchor` (neither row
  // preview `unseenPreview` nor a named mention) covers `olderThreadMention`.
  await unread.markThrough(
    { kind: "thread", channelId: CHANNEL, rootId: ROOT_B },
    untaggedAnchor.id,
  );
  expect(unread.inbox().items[1]?.mention?.unreadCount).toBe(0);
});

test("mark_unread from a message preserves older read mentions and restores newer ones, applied reads survive offline restart, and relay-only thread reads clear mentions", async () => {
  const m1 = mentionMsg("older @me", 2_000);
  const m2 = mentionMsg("newer @me", 2_010);
  const relayReply = mentionMsg("relay-only @me", 2_020, { root: ROOT_A });
  const { storage, base, unread } = await mentionHarness({
    rows: [
      conversationRow(CHANNEL, { unread: true, preview: m2.id }),
      mutedThread(ROOT_A, relayReply.id),
    ],
    totals: { channel: 1, mention: 3 },
    mentions: [relayReply.id, m2.id, m1.id],
    mentionsAfter: 1_000,
    postWriteSyncDebounceMs: 10_000,
    request: (baseReq) => async (path, body, signal) => {
      if (body !== undefined) {
        const count = (body as { intents: unknown[] }).intents.length;
        return Response.json(applied(count));
      }
      return baseReq(path, body, signal);
    },
    events: [m1, m2, relayReply],
    inbox: [
      mentionInbox(m1),
      mentionInbox(m2),
      mentionInbox(relayReply, { root: ROOT_A }),
    ],
    configureBase: (b) => {
      vi.spyOn(b, "snapshot").mockImplementation((target) => ({
        target,
        observedCount: 0,
        attentionCount: 0,
        coverage:
          target.kind === "thread" && target.rootId === ROOT_A
            ? "unknown"
            : "observed",
        freshness: "observed",
        manual: "none",
      }));
      (
        b as unknown as {
          prepareThreadRead: (channelId: string, rootId: string) => () => never;
        }
      ).prepareThreadRead = () => {
        throw new Error("missing root");
      };
    },
  });

  // 1. Whole-channel read then mark newer m2 unread: m1 stays read, only m2 returns unread.
  await unread.markChannelRead(CHANNEL);
  expect(
    unread
      .inbox()
      .items.slice(0, 2)
      .map((i) => i.unreadCount),
  ).toEqual([0, 0]);
  await unread.markUnreadLocal({
    kind: "message",
    channelId: CHANNEL,
    messageId: m2.id,
  });
  expect(
    unread
      .inbox()
      .items.slice(0, 2)
      .map((i) => i.unreadCount),
  ).toEqual([0, 1]);

  // 2. Read m2 individually then mark older m1 unread: both m1 and newer m2 return unread.
  await unread.markMessageRead(CHANNEL, m2.id);
  expect(
    unread
      .inbox()
      .items.slice(0, 2)
      .map((i) => i.unreadCount),
  ).toEqual([0, 0]);
  await unread.markUnreadLocal({
    kind: "message",
    channelId: CHANNEL,
    messageId: m1.id,
  });
  expect(
    unread
      .inbox()
      .items.slice(0, 2)
      .map((i) => i.unreadCount),
  ).toEqual([1, 1]);

  // 3. Relay-only thread prepareThreadRead (when root isn't loaded locally) clears its mention immediately.
  const finish = unread.prepareThreadRead?.(CHANNEL, ROOT_A);
  expect(finish).toBeDefined();
  await finish?.();
  expect(unread.inbox().items[2]?.unreadCount).toBe(0);

  // 4. Offline restart after applied read (before post-write `since`) keeps relayReply read on disk.
  const offlineStore = createTestStore({
    host: {
      request: async () => new Response(null, { status: 503 }),
    },
    storage,
    carried: true,
    nipRsSettled: true,
  });
  await offlineStore.whenHydrated();
  offlineStore.settleCarryover();
  expect(offlineStore.snapshot().mentions).toEqual([m2.id, m1.id]);
  expect(offlineStore.snapshot().totals?.mention).toBe(2);
  const offlineUnread = createActivityUnread({
    base,
    store: offlineStore,
    viewer: me.pubkey,
    event: (id) =>
      id === m1.id
        ? m1
        : id === m2.id
          ? m2
          : id === relayReply.id
            ? relayReply
            : undefined,
    seen: nothingSeen,
    markChannelsReadThrough: noBatch,
  });
  expect(offlineUnread.inbox().items[2]?.unreadCount).toBe(0);
});
