import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { ActivityApiHost } from "./activity-api";
import type { ReadFilter, RelayEvent } from "./events";
import type { LiveCallbacks, LiveProvenance } from "./live";
import { readJournal, type ReadJournal } from "./read-state-storage";
import { createRelaySession } from "./session";
import { hasUnread } from "./inbox";
import { plainText } from "../markdown/plain-text";
import type { ReadStateSigning } from "./read-state-host";
import { memoryThreadFollows } from "./thread-follows";
import { rowUnread } from "./unread";
import {
  applied,
  conversationRow,
  hex,
  memoryStorage,
  OTHER,
  scriptedRelay,
  threadRow,
  totals,
} from "./activity-relay-fixture";
import {
  createQuietAgentRegistry,
  type QuietAgentRegistry,
} from "./quiet-agents";
import { createShadowReportRegistry } from "./activity-shadow";
import { keypair, message, metadata, roster, signed } from "./testing";
import {
  decodeReadState,
  signReadState,
  // @ts-expect-error Test the production Node codec with disposable identities.
} from "../../../browser-host/read-state.mjs";

const owners: ReturnType<typeof createRelaySession>[] = [];
afterEach(() => {
  for (const owner of owners.splice(0)) owner.dispose();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const CHANNEL = "other";
const CARRIED_FLAGS = { v: 1, carried: true, mutesMoved: true } as const;
const saved = (unread: boolean) => ({
  v: 1,
  marker: "100.5",
  rows: [conversationRow(CHANNEL, { unread, preview: hex("a") })],
  totals: totals({ channel: unread ? 1 : 0 }),
});

/** A session on a relay that serves `/buzz/v1`, started from a saved list,
 * in a build that takes unread from it unless `flag` says otherwise. */
function setup(
  storage = memoryStorage(saved(true), CARRIED_FLAGS),
  flag = "1",
  peer = keypair(),
  viewer = keypair(),
  relayHost: {
    activityApi?: ActivityApiHost;
    scope?: string;
    query?: (filters: readonly ReadFilter[]) => Promise<RelayEvent[]>;
  } = {},
  preferredMutes?: string[],
  quietAgents?: QuietAgentRegistry,
) {
  vi.stubEnv("VITE_BUZZ_RELAY_V1_UNREAD", flag);
  const relayKey = keypair();
  const relay = scriptedRelay();
  let receive: (
    events: readonly RelayEvent[],
    provenance?: LiveProvenance,
  ) => void = () => {};
  /** The rosters and metadata sent live, which a discovery read returns too. */
  const discovery: RelayEvent[] = [];
  let established: LiveCallbacks["established"] = () => {};
  let state: LiveCallbacks["state"] = () => {};
  let journal: ReadJournal | undefined;
  const published: RelayEvent[] = [];
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relayKey.pubkey,
      media: () => undefined,
      activityApi: relay.host,
      ...(preferredMutes
        ? {
            decodeSidebarPreferences: async () => ({
              sections: [],
              assignments: {},
              starred: [],
              muted: preferredMutes,
            }),
          }
        : {}),
      writer: {
        sign: async (template) => signed(viewer, template),
        publish: async (event) => {
          published.push(event);
        },
      },
      ...relayHost,
      query: async (filters) => [
        ...discovery.filter((event) =>
          filters.some(({ kinds }) => kinds?.includes(event.kind)),
        ),
        ...((await relayHost.query?.(filters)) ?? []),
      ],
      readState: {
        decode: async (events: readonly RelayEvent[]) =>
          decodeReadState(events, viewer.secret),
        sign: async (intent: ReadStateSigning) =>
          signReadState(intent, viewer.secret),
        publish: async () => {},
      },
      subscribe(callbacks) {
        receive = (events, provenance) => {
          discovery.push(
            ...events.filter(({ kind }) => kind === 39000 || kind === 39002),
          );
          callbacks.receive(events, provenance);
        };
        established = callbacks.established;
        state = callbacks.state;
        return { update() {}, retry() {}, dispose() {} };
      },
    },
    {
      readStateFloor: () => 0,
      activityStorage: storage,
      threadFollows: memoryThreadFollows(),
      outboxStorage: { load: () => [], save() {} },
      ...(quietAgents ? { quietAgents } : {}),
      ...(flag === "1" || flag === "on" ? { activityMode: "on" as const } : {}),
      readPublisherLock: async (_signal, work) => work(),
      readStateStorage: {
        capture: async () => structuredClone(journal),
        async update(change) {
          journal = readJournal(change(journal), viewer.pubkey);
          return journal;
        },
        close() {},
      },
    },
  );
  owners.push(owner);
  receive([
    roster(relayKey, CHANNEL, [viewer.pubkey], 10),
    metadata(relayKey, CHANNEL, CHANNEL, 10),
  ]);
  const snapshot = () =>
    owner.session.unread.snapshot({ kind: "channel", channelId: CHANNEL });
  return {
    ...owner,
    relay,
    peer,
    viewer,
    relayKey,
    published,
    receive,
    snapshot,
    establish: (...args: Parameters<LiveCallbacks["established"]>) =>
      established(...args),
    state: (snapshot: Parameters<LiveCallbacks["state"]>[0]) => state(snapshot),
  };
}

it("a cold start shows the saved relay row before any read", () => {
  const h = setup();
  // Unread on the relay (marked unread on another device), with no local
  // evidence at all.
  expect(rowUnread(h.snapshot(), false, false)).toBe(true);
  expect(h.session.relayActivity?.snapshot().totals?.channel).toBe(1);
});

it("the relay's mutes decide once read this session, and not before carryover or in shadow mode", async () => {
  vi.useFakeTimers();
  const listed = "a5f83450-f4a9-41a6-8190-73d99d534a8e";
  const list = {
    ...saved(false),
    rows: [conversationRow(listed, { unread: false, muted: false })],
  };
  const muted = (h: ReturnType<typeof setup>) =>
    h.session.relayActivity?.muted();
  // Both muted in preferences; the relay unmuted `listed` elsewhere and does
  // not list CHANNEL.
  const h = setup(
    memoryStorage(list, CARRIED_FLAGS),
    "1",
    keypair(),
    keypair(),
    {},
    [listed, CHANNEL],
  );
  h.receive([
    roster(h.relayKey, listed, [h.viewer.pubkey], 10),
    metadata(h.relayKey, listed, listed, 10),
  ]);
  await h.session.sidebarPreferences.ensure();
  // Saved rows can predate an unmute made elsewhere while the app was closed.
  expect(muted(h)).toBeUndefined();
  for (let read = 0; read < 8; read++)
    h.relay.read({ rows: [], totals: null, marker: "100.6" });
  h.state({ status: "connected", routes: [] });
  h.establish(undefined, { route: "membership", continuous: false });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(muted(h)).toEqual([CHANNEL]);
  // A mute counts before the relay answers.
  h.relay.write({ outcomes: ["unknown"], rows: [] });
  void h.session.relayActivity?.mute(listed, true);
  await vi.advanceTimersByTimeAsync(0);
  expect(muted(h)).toEqual([listed, CHANNEL]);
  expect(muted(setup(memoryStorage(list)))).toBeUndefined();
  expect(
    muted(setup(memoryStorage(list, CARRIED_FLAGS), "shadow")),
  ).toBeUndefined();
});

it("a saved read row stays read whatever local evidence says", () => {
  const h = setup(memoryStorage(saved(false), CARRIED_FLAGS));
  expect(h.snapshot().row?.observedCount).toBe(0);
  expect(rowUnread(h.snapshot(), false, false)).toBe(false);
});

it("in on mode, row views stay on NIP-RS until carryover finishes so pre-migration unreads never flash as read", () => {
  // Relay lists CHANNEL read, carryover has NOT finished yet (`carried: false`),
  // and NIP-RS has an unread peer message -> UI must keep showing it unread.
  const preCarry = setup(memoryStorage(saved(false)), "on");
  preCarry.receive([message(preCarry.peer, CHANNEL, "pre-carry unread", 20)]);
  expect(rowUnread(preCarry.snapshot(), false, false)).toBe(true);

  // Once carryover has finished (`CARRIED_FLAGS`), on mode switches to relay rows.
  const postCarry = setup(memoryStorage(saved(false), CARRIED_FLAGS), "on");
  postCarry.receive([
    message(postCarry.peer, CHANNEL, "post-carry unread", 20),
  ]);
  expect(rowUnread(postCarry.snapshot(), false, false)).toBe(false);
});

it("marking a channel read shows at once in the store, and the mark waits for the NIP-RS carryover", async () => {
  const h = setup(memoryStorage(saved(true)));
  h.relay.write({ outcomes: ["applied"], rows: [] });
  h.relay.read({ rows: [], totals: null, marker: "100.6" });
  await h.session.unread.markChannelRead(CHANNEL);
  expect(
    h.session.relayActivity?.snapshot().rows.get(`channel:${CHANNEL}`)?.unread,
  ).toBe(false);
  expect(h.session.relayActivity?.snapshot().totals?.channel).toBe(0);
  // The relay closes the account's carryover on its first mark, and this
  // build runs no carryover, so no mark reaches it.
  await vi.waitFor(() => expect(h.relay.reads()).toHaveLength(1));
  expect(h.relay.writes()).toEqual([]);
});

it.each(["shadow", "on"] as const)(
  "in %s mode, a newer live message after a held mark makes the relay row unread again",
  async (mode) => {
    const h = setup(memoryStorage(saved(true)), mode);
    await h.session.unread.markChannelRead(CHANNEL);
    expect(
      h.session.relayActivity?.snapshot().rows.get(`channel:${CHANNEL}`)
        ?.unread,
    ).toBe(false);

    h.receive([message(h.peer, CHANNEL, "new after read", 30)], {
      phase: "live",
      channelId: CHANNEL,
    });
    expect(
      h.session.relayActivity?.snapshot().rows.get(`channel:${CHANNEL}`)
        ?.unread,
    ).toBe(true);
    expect(h.session.relayActivity?.snapshot().totals?.channel).toBe(1);
  },
);

it.each(["shadow", "on"] as const)(
  "in %s mode, a since read returning the same live preview with a different relay at keeps a held mark read",
  async (mode) => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const h = setup(memoryStorage(saved(false)), mode);
    const live = message(h.peer, CHANNEL, "live msg", 30);
    h.relay.read({ rows: [], totals: null, marker: "100.6" });
    await vi.advanceTimersByTimeAsync(0);
    h.receive([live], { phase: "live", channelId: CHANNEL });
    expect(
      h.session.relayActivity?.snapshot().rows.get(`channel:${CHANNEL}`)
        ?.unread,
    ).toBe(true);

    // Read the live message while writes are held.
    await h.session.unread.markChannelRead(CHANNEL);
    expect(
      h.session.relayActivity?.snapshot().rows.get(`channel:${CHANNEL}`)
        ?.unread,
    ).toBe(false);

    // Reconnect since read redelivers that same message with a different relay `at`.
    h.relay.read({
      rows: [
        {
          ...conversationRow(CHANNEL, { unread: true, preview: live.id }),
          at: 1796742999,
        },
      ],
      totals: totals({ channel: 1 }),
      marker: "100.7",
    });
    h.state({ status: "retrying", routes: [] });
    h.state({ status: "connected", routes: [] });
    h.establish(undefined, { route: "membership", continuous: true });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(
      h.session.relayActivity?.snapshot().rows.get(`channel:${CHANNEL}`)
        ?.unread,
    ).toBe(false);
    expect(h.session.relayActivity?.snapshot().totals?.channel).toBe(0);
    if (mode === "on")
      expect(rowUnread(h.snapshot(), false, false)).toBe(false);
    vi.restoreAllMocks();
  },
);

const DM = "direct";
/** A saved list the relay shows read, with this device's evidence loaded. */
function markable() {
  const peer = keypair();
  const viewer = keypair();
  // The viewer's own thread, so its replies are Activity.
  const top = message(viewer, CHANNEL, "top", 11);
  const reply = message(peer, CHANNEL, "reply", 12, [
    ["e", top.id, "", "reply"],
  ]);
  const h = setup(
    memoryStorage(
      {
        v: 1,
        marker: "100.5",
        rows: [
          conversationRow(CHANNEL, { unread: false, preview: hex("a") }),
          conversationRow(DM, { kind: "dm", unread: false, preview: hex("b") }),
          threadRow(top.id, CHANNEL, { unread: false }),
        ],
        totals: totals(),
      },
      CARRIED_FLAGS,
    ),
    "1",
    peer,
    viewer,
  );
  h.receive([
    roster(h.relayKey, DM, [h.viewer.pubkey], 10),
    metadata(h.relayKey, DM, "DM", 10, [["t", "dm"]]),
  ]);
  const dm = message(peer, DM, "hello", 13);
  const plain = message(peer, CHANNEL, "plain", 14);
  h.receive([top, reply, dm, plain]);
  const { unread } = h.session;
  const mark = (channelId: string, messageId: string) =>
    unread.markUnreadLocal({ kind: "message", channelId, messageId });
  return { ...h, top, reply, dm, plain, unread, mark };
}

it("a message marked unread on this device stays unread in a channel the relay lists read, and sends nothing", async () => {
  const h = markable();
  await h.unread.reading(CHANNEL).catchUp(h.plain.id);
  expect(rowUnread(h.snapshot(), false, false)).toBe(false);
  await h.mark(CHANNEL, h.plain.id);
  expect(h.snapshot().row).toMatchObject({ markedCount: 1 });
  expect(rowUnread(h.snapshot(), false, false)).toBe(true);
  // Read here, it goes quiet again.
  await h.unread.markMessageRead(CHANNEL, h.plain.id);
  expect(rowUnread(h.snapshot(), false, false)).toBe(false);
  expect(
    h.relay
      .writes()
      .filter((r) => JSON.stringify(r.body).includes("mark_unread")),
  ).toEqual([]);
});

it("a DM message marked unread on this device stays in Activity and lights its row, though the relay lists the DM read", async () => {
  const h = markable();
  await h.unread.reading(DM).catchUp(h.dm.id);
  expect(h.unread.inbox().items.filter(hasUnread)).toEqual([]);
  await h.mark(DM, h.dm.id);
  expect(h.unread.inbox().items.filter(hasUnread)).toMatchObject([
    { channelId: DM, unreadCount: 1, manual: true },
  ]);
  const snapshot = h.unread.snapshot({ kind: "channel", channelId: DM });
  expect(snapshot.row).toMatchObject({ observedCount: 1, attentionCount: 1 });
  expect(rowUnread(snapshot, true, false)).toBe(true);
  // Reading it here ends the mark.
  await h.unread.markMessageRead(DM, h.dm.id);
  expect(h.unread.inbox().items.filter(hasUnread)).toEqual([]);
  expect(
    h.relay
      .writes()
      .filter((r) => JSON.stringify(r.body).includes("mark_unread")),
  ).toEqual([]);
});

it("a device-marked DM thread reply opens the reply even with a newer NIP-RS-unread top-level message", async () => {
  const h = markable();
  const dmRoot = message(h.viewer, DM, "dm root", 15);
  const dmReply = message(h.peer, DM, "dm thread reply", 16, [
    ["e", dmRoot.id, "", "reply"],
  ]);
  h.receive([dmRoot, dmReply]);
  await h.unread.reading(DM).catchUp(dmReply.id);
  // A newer top-level message still unread only in NIP-RS; the relay lists the DM read.
  const dmNewer = message(h.peer, DM, "newer top-level", 18);
  h.receive([dmNewer]);
  expect(h.unread.inbox().items.filter(hasUnread)).toEqual([]);
  // Mark the earlier thread reply unread on this device: Activity must open that thread.
  await h.mark(DM, dmReply.id);
  const [item] = h.unread.inbox().items.filter(hasUnread);
  expect(item).toMatchObject({
    channelId: DM,
    unreadCount: 1,
    manual: true,
    messageId: dmReply.id,
    rootId: dmRoot.id,
    threadOnly: true,
    preview: "dm thread reply",
    previewMessageId: dmReply.id,
    createdAt: 16,
  });
  // Marking the newer top-level message too clears threadOnly and shows the newer preview.
  await h.mark(DM, dmNewer.id);
  const [mixed] = h.unread.inbox().items.filter(hasUnread);
  expect(mixed).toMatchObject({
    channelId: DM,
    unreadCount: 2,
    manual: true,
    messageId: dmReply.id,
    rootId: dmRoot.id,
    preview: "newer top-level",
    previewMessageId: dmNewer.id,
    createdAt: 18,
  });
  expect(mixed?.threadOnly).toBeUndefined();
});

it("refreshes a device-marked DM reply preview and notifies inbox subscribers when edited after marking", async () => {
  const h = markable();
  const dmRoot = message(h.viewer, DM, "dm root", 15);
  const dmReply = message(h.peer, DM, "original marked reply", 16, [
    ["e", dmRoot.id, "", "reply"],
  ]);
  const dmNewer = message(h.peer, DM, "newer base preview", 18);
  h.receive([dmRoot, dmReply]);
  await h.unread.reading(DM).catchUp(dmReply.id);
  h.receive([dmNewer]);

  // Mark the older reply unread while the newer top-level DM remains the base preview.
  await h.mark(DM, dmReply.id);
  const before = h.unread.inbox().items.find((item) => item.channelId === DM);
  expect(before).toMatchObject({
    preview: "original marked reply",
    previewMessageId: dmReply.id,
  });

  const notified = vi.fn();
  const stop = h.unread.subscribeInbox(notified);
  // Deliver an edit (kind 40003) to the marked reply after Activity was already displayed.
  const edit = signed(h.peer, {
    kind: 40003,
    content: "edited marked reply",
    created_at: 19,
    tags: [
      ["h", DM],
      ["e", dmReply.id],
    ],
  });
  h.receive([edit], { phase: "live", channelId: DM });
  await vi.waitFor(() => expect(notified).toHaveBeenCalled());

  const after = h.unread.inbox().items.find((item) => item.channelId === DM);
  expect(after).toMatchObject({
    preview: "edited marked reply",
    previewMessageId: dmReply.id,
  });
  stop();
});

it("a device-marked DM preview reuses folded edits and image attachment labels, and rejects non-content thread roots", async () => {
  const h = markable();
  const dmRoot = message(h.viewer, DM, "dm root", 15);
  const dmReply = message(h.peer, DM, "old message", 16, [
    ["e", dmRoot.id, "", "reply"],
  ]);
  const replyEdit = signed(h.peer, {
    kind: 40003,
    content: "corrected message",
    created_at: 17,
    tags: [
      ["h", DM],
      ["e", dmReply.id],
    ],
  });
  const imageMsg = message(h.peer, DM, "", 18, [
    ["imeta", "url https://example.org/photo.png", "m image/png"],
  ]);
  const reaction = signed(h.peer, {
    kind: 7,
    content: "+",
    created_at: 19,
    tags: [
      ["h", DM],
      ["e", dmRoot.id],
    ],
  });
  const bogusReply = message(h.peer, DM, "reply to reaction", 20, [
    ["e", reaction.id, "", "root"],
    ["e", reaction.id, "", "reply"],
  ]);
  const newerTop = message(h.peer, DM, "newer top-level", 22);
  h.receive([dmRoot, dmReply, replyEdit, imageMsg, reaction, bogusReply]);
  await h.unread.reading(DM).catchUp(bogusReply.id);
  h.receive([newerTop]);

  // Edited marked reply shows the folded edited preview, not the superseded original.
  await h.mark(DM, dmReply.id);
  expect(h.unread.inbox().items.filter(hasUnread)[0]).toMatchObject({
    channelId: DM,
    messageId: dmReply.id,
    rootId: dmRoot.id,
    threadOnly: true,
    preview: "corrected message",
    previewMessageId: dmReply.id,
    previewMentions: { edited: true },
  });
  await h.unread.markMessageRead(DM, dmReply.id);

  // Image-only marked message shows "Image", not blank.
  await h.mark(DM, imageMsg.id);
  expect(h.unread.inbox().items.filter(hasUnread)[0]).toMatchObject({
    channelId: DM,
    messageId: imageMsg.id,
    preview: "Image",
    previewMessageId: imageMsg.id,
  });
  await h.unread.markMessageRead(DM, imageMsg.id);

  // A reply whose root tag points at a non-content event (reaction) fails closed.
  await h.mark(DM, bogusReply.id);
  const [bogus] = h.unread.inbox().items.filter(hasUnread);
  expect(bogus).toMatchObject({
    channelId: DM,
    messageId: bogusReply.id,
    rootUnknown: true,
    preview: "reply to reaction",
  });
  expect(bogus?.rootId).toBeUndefined();
  expect(bogus?.threadOnly).toBeUndefined();
});

it("a reply marked unread on this device keeps its thread in Activity, though the relay lists the thread read", async () => {
  const h = markable();
  await h.unread.reading(CHANNEL, h.top.id).catchUp(h.reply.id, h.top.id);
  expect(h.unread.activity(CHANNEL).items).toEqual([]);
  await h.mark(CHANNEL, h.reply.id);
  expect(h.unread.activity(CHANNEL).items?.map((item) => item.rootId)).toEqual([
    h.top.id,
  ]);
  await h.unread.markMessageRead(CHANNEL, h.reply.id);
  expect(h.unread.activity(CHANNEL).items).toEqual([]);
  expect(
    h.relay
      .writes()
      .filter((r) => JSON.stringify(r.body).includes("mark_unread")),
  ).toEqual([]);
});

/** Waits for startup to settle, as a view mounting later would find it: the
 * relay's start read has come back (unanswered here, so the saved list stays,
 * marked stale) and its retry waits out a backoff. */
const settle = (h: ReturnType<typeof markable>) =>
  vi.waitFor(() =>
    expect(h.session.relayActivity?.snapshot().status).toBe("stale"),
  );

it("a DM marked unread here, with no read and no relay refresh, reaches a subscribed Inbox", async () => {
  const h = markable();
  // The relay lists the DM read, but NIP-RS still counts the message.
  await settle(h);
  expect(h.unread.inbox().items.filter(hasUnread)).toEqual([]);
  const listener = vi.fn();
  const stop = h.unread.subscribeInbox(listener);
  // The DM's sidebar row, where a mention-like mark leaves its counts as they were.
  const row = vi.fn();
  const stopRow = h.unread.subscribe({ kind: "channel", channelId: DM }, row);
  const reads = h.relay.reads().length;
  await h.mark(DM, h.dm.id);
  expect(listener).toHaveBeenCalled();
  expect(row).toHaveBeenCalled();
  expect(h.unread.inbox().items.filter(hasUnread)).toMatchObject([
    { channelId: DM, unreadCount: 1, manual: true },
  ]);
  expect(h.relay.reads()).toHaveLength(reads);
  expect(h.relay.writes()).toEqual([]);
  // Read here, the subscribed Inbox hears that too.
  listener.mockClear();
  await h.unread.markMessageRead(DM, h.dm.id);
  expect(listener).toHaveBeenCalled();
  expect(h.unread.inbox().items.filter(hasUnread)).toEqual([]);
  stop();
  stopRow();
});

it("a reply marked unread here, with no read and no relay refresh, reaches a subscribed Activity view", async () => {
  const h = markable();
  await settle(h);
  expect(h.unread.activity(CHANNEL).items).toEqual([]);
  const listener = vi.fn();
  const stop = h.unread.subscribeActivity(CHANNEL, listener);
  const reads = h.relay.reads().length;
  await h.mark(CHANNEL, h.reply.id);
  expect(listener).toHaveBeenCalled();
  expect(h.unread.activity(CHANNEL).items?.map((item) => item.rootId)).toEqual([
    h.top.id,
  ]);
  expect(h.relay.reads()).toHaveLength(reads);
  expect(h.relay.writes()).toEqual([]);
  listener.mockClear();
  await h.unread.markMessageRead(CHANNEL, h.reply.id);
  expect(listener).toHaveBeenCalled();
  expect(h.unread.activity(CHANNEL).items).toEqual([]);
  stop();
});

it("a thread root marked unread here keeps its thread in Activity, with no read and no relay refresh", async () => {
  const h = markable();
  await settle(h);
  expect(h.unread.activity(CHANNEL).items).toEqual([]);
  const listener = vi.fn();
  const stop = h.unread.subscribeActivity(CHANNEL, listener);
  await h.mark(CHANNEL, h.top.id);
  expect(listener).toHaveBeenCalled();
  expect(h.unread.activity(CHANNEL).items?.map((item) => item.rootId)).toEqual([
    h.top.id,
  ]);
  expect(h.relay.writes()).toEqual([]);
  stop();
});

it("a message marked unread here reaches a subscribed sidebar row with no read", async () => {
  const h = markable();
  await settle(h);
  const listener = vi.fn();
  const stop = h.unread.subscribe(
    { kind: "channel", channelId: CHANNEL },
    listener,
  );
  expect(rowUnread(h.snapshot(), false, false)).toBe(false);
  await h.mark(CHANNEL, h.plain.id);
  expect(listener).toHaveBeenCalled();
  expect(rowUnread(h.snapshot(), false, false)).toBe(true);
  stop();
});

it("a build without the flag never reads or writes /buzz/v1, though the relay serves it", async () => {
  vi.useFakeTimers();
  const h = setup(memoryStorage(saved(true)), "");
  expect(h.session.relayActivity).toBeUndefined();
  expect(h.snapshot().row).toBeUndefined();
  // Starting, reading the channel and reconnecting touch nothing.
  await h.session.unread.markChannelRead(CHANNEL);
  h.state({ status: "connected", routes: [] });
  h.establish(undefined, { route: "membership", continuous: false });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.relay.sent).toEqual([]);
});

it.each([
  ["shadow", true],
  ["on", true],
  ["1", true],
  ["off", false],
] as const)(
  "session builds the relay activity store when mode is %s (%s)",
  (flag, built) => {
    const h = setup(memoryStorage(saved(true)), flag);
    expect(h.session.relayActivity !== undefined).toBe(built);
  },
);

it("shadow mode keeps UI unread on NIP-RS while loading relay state in the background", () => {
  const h = setup(memoryStorage(saved(true)), "shadow");
  expect(h.session.relayActivity?.mode).toBe("shadow");
  expect(h.session.relayActivity?.snapshot().totals?.channel).toBe(1);
  // Relay lists the channel unread, but NIP-RS has no unread evidence: UI shows read.
  expect(rowUnread(h.snapshot(), false, false)).toBe(false);
});

it("without /buzz/v1 the session has no relay list and unread is NIP-RS alone", () => {
  const viewer = keypair();
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: keypair().pubkey,
      query: async () => [],
      media: () => undefined,
      subscribe: () => ({ update() {}, retry() {}, dispose() {} }),
    },
    { readStateFloor: () => 0 },
  );
  owners.push(owner);
  expect(owner.session.relayActivity).toBeUndefined();
  expect(
    owner.session.unread.snapshot({ kind: "channel", channelId: CHANNEL }).row,
  ).toBeUndefined();
});

it("a live message from someone else makes the saved read row unread", () => {
  const h = setup(memoryStorage(saved(false)));
  h.receive([message(h.peer, CHANNEL, "hello", 20)], {
    phase: "live",
    channelId: CHANNEL,
  });
  expect(
    h.session.relayActivity?.snapshot().rows.get(`channel:${CHANNEL}`)?.unread,
  ).toBe(true);
});

it("your own live message reads its row at once only when you sent it here", async () => {
  const h = setup();
  const live = (event: RelayEvent) =>
    h.receive([event], { phase: "live", channelId: CHANNEL });
  // The relay sent this one at the time you had scheduled, on any device.
  live(message(h.viewer, CHANNEL, "scheduled", 20));
  expect(rowUnread(h.snapshot(), false, false)).toBe(true);
  h.session.messages.send(CHANNEL, "back now");
  await vi.waitFor(() => expect(h.published).toHaveLength(1));
  for (const event of h.published) live(event);
  expect(rowUnread(h.snapshot(), false, false)).toBe(false);
});

// The roster reloads after a clear, and a joined channel reads the list.
it("clearing the cache reads the relay list from page one again", async () => {
  vi.useFakeTimers();
  const h = setup();
  await h.clearCache();
  expect(h.snapshot().row).toBeUndefined();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(h.relay.reads().at(-1)?.path).toBe("/me/activity?limit=500");
});

it("a reconnect reads the relay list `since`, even when the stream resumed", async () => {
  vi.useFakeTimers();
  const h = setup();
  for (let read = 0; read < 8; read++)
    h.relay.read({ rows: [], totals: null, marker: "100.5" });
  h.state({ status: "connected", routes: [] });
  h.establish(undefined, { route: "membership", continuous: false });
  await vi.advanceTimersByTimeAsync(10_000);
  const reads = h.relay.reads().length;
  // The stream drops and its replay resumes with no gap; the relay's rows
  // still owe a read.
  h.state({ status: "retrying", routes: [] });
  h.state({ status: "connected", routes: [] });
  h.establish(undefined, { route: "membership", continuous: true });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(h.relay.reads()).toHaveLength(reads + 1);
  expect(h.relay.reads().at(-1)?.path).toBe("/me/activity?since=100.5");
});

it("a session runs one-time NIP-RS carryover, opens the hold, persists carried, and sends later marks", async () => {
  vi.stubEnv("VITE_BUZZ_RELAY_V1_UNREAD", "shadow");
  const viewer = keypair();
  const peer = keypair();
  const relayKey = keypair();
  const relay = scriptedRelay();
  for (let i = 0; i < 6; i++)
    relay.read({ rows: [], totals: null, marker: `100.${6 + i}` });
  relay.write(applied(1)); // carry_unread
  relay.write(applied(1)); // post-carryover mark_through
  const secondWrite = new Promise<void>((go) => {
    const request = relay.host.request;
    let writes = 0;
    relay.host.request = (path, body, signal) => {
      const response = request(path, body, signal);
      if (body !== undefined && ++writes === 2) go();
      return response;
    };
  });

  const unreadMsg = message(peer, CHANNEL, "unread before switch", 20);
  const rosterEvents = [
    roster(relayKey, CHANNEL, [viewer.pubkey], 10),
    metadata(relayKey, CHANNEL, CHANNEL, 10),
  ];
  const nipRsEvent = await signReadState(
    {
      slot: "a".repeat(32),
      createdAt: 15,
      blob: { v: 1, client_id: "device-1", contexts: { [CHANNEL]: 12 } },
    },
    viewer.secret,
    15,
  );
  const storage = memoryStorage(saved(false));
  const shadowReports = createShadowReportRegistry();
  let journal: ReadJournal | undefined;
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relayKey.pubkey,
      query: async (filters) => {
        const kinds = filters.flatMap((f) => f.kinds ?? []);
        if (kinds.includes(30078)) return [nipRsEvent];
        if (kinds.includes(39002) || kinds.includes(39000)) return rosterEvents;
        if (kinds.includes(9)) return [unreadMsg];
        return [];
      },
      media: () => undefined,
      activityApi: relay.host,
      readState: {
        decode: async (events: readonly RelayEvent[]) =>
          decodeReadState(events, viewer.secret),
        sign: async (intent: ReadStateSigning) =>
          signReadState(intent, viewer.secret),
        publish: async () => {},
      },
      subscribe: () => ({ update() {}, retry() {}, dispose() {} }),
    },
    {
      readStateFloor: () => 0,
      activityStorage: storage,
      shadowReports,
      readPublisherLock: async (_signal, work) => work(),
      readStateStorage: {
        capture: async () => structuredClone(journal),
        async update(change) {
          journal = readJournal(change(journal), viewer.pubkey);
          return journal;
        },
        close() {},
      },
    },
  );
  owners.push(owner);
  owner.session.channels.ensureList();
  await owner.session.unread.ensure();

  // Carryover runs end-to-end: sends carry_unread, persists carried, opens the hold.
  await vi.waitFor(() =>
    expect(shadowReports.snapshot()?.carryover).toBe("done"),
  );
  expect(storage.flagValue).toEqual({
    v: 1,
    carried: true,
    mutesMoved: true,
  });
  expect(relay.writes()[0]?.body).toEqual({
    intents: [{ type: "carry_unread", target: { channel_id: CHANNEL } }],
  });

  // With carryover settled and the hold open, a local read now POSTs mark_through.
  await owner.session.unread.markChannelRead(CHANNEL);
  await secondWrite;
  expect(relay.writes()).toHaveLength(2);
  expect(relay.writes()[1]?.body).toMatchObject({
    intents: [{ type: "mark_through", target: { channel_id: CHANNEL } }],
  });
  shadowReports.dispose();
});

it("on a relay without /buzz/v1, each confirmed NIP-RS publish refreshes the shadow timing report", async () => {
  vi.useFakeTimers();
  vi.stubEnv("VITE_BUZZ_RELAY_V1_UNREAD", "shadow");
  const viewer = keypair();
  const peer = keypair();
  const relayKey = keypair();
  const shadowReports = createShadowReportRegistry();
  const published: RelayEvent[] = [];
  let receive: LiveCallbacks["receive"] = () => {};
  let journal: ReadJournal | undefined;
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relayKey.pubkey,
      query: async (filters) =>
        filters.some((f) => f.kinds?.includes(30078))
          ? published.slice(-1)
          : [],
      media: () => undefined,
      readState: {
        decode: async (events: readonly RelayEvent[]) =>
          decodeReadState(events, viewer.secret),
        sign: async (intent: ReadStateSigning) =>
          signReadState(intent, viewer.secret),
        publish: async (event: RelayEvent) => {
          published.push(event);
        },
      },
      subscribe(callbacks) {
        receive = callbacks.receive;
        return { update() {}, retry() {}, dispose() {} };
      },
    },
    {
      readStateFloor: () => 0,
      shadowReports,
      readPublisherLock: async (_signal, work) => work(),
      readStateStorage: {
        capture: async () => structuredClone(journal),
        async update(change) {
          journal = readJournal(change(journal), viewer.pubkey);
          return journal;
        },
        close() {},
      },
    },
  );
  owners.push(owner);
  receive([
    roster(relayKey, CHANNEL, [viewer.pubkey], 10),
    metadata(relayKey, CHANNEL, CHANNEL, 10),
    message(peer, CHANNEL, "unread", 20),
  ]);
  const publishCount = () =>
    shadowReports.snapshot()?.health?.timing?.nipRsPublishMs.count ?? 0;
  expect(shadowReports.snapshot()?.relay).toBe("unsupported");
  expect(publishCount()).toBe(0);

  await owner.session.unread.markChannelRead(CHANNEL);
  // Past the read-state publish debounce.
  await vi.advanceTimersByTimeAsync(10_000);
  expect(published).toHaveLength(1);
  expect(publishCount()).toBe(1);
  shadowReports.dispose();
});

/** A session over a relay that keeps a read position by arrival. */
function arrivalSession(first: RelayEvent, peer: ReturnType<typeof keypair>) {
  const arrived: RelayEvent[] = [first];
  let manual = false;
  let through = -1;
  let marker = 0;
  const marks: string[][] = [];
  /** What the relay holds, whatever this device last read of it. */
  const relayUnread = () => manual || through < arrived.length - 1;
  const row = () =>
    conversationRow(CHANNEL, {
      unread: relayUnread(),
      preview: (arrived.at(-1) as RelayEvent).id,
    });
  const h = setup(
    memoryStorage(undefined, CARRIED_FLAGS),
    "on",
    peer,
    keypair(),
    {
      query: async () => [
        roster(h.relayKey, CHANNEL, [h.viewer.pubkey, peer.pubkey], 11),
      ],
      activityApi: {
        async request(_path, body) {
          const intents = (body as { intents?: { message_id: string }[] })
            ?.intents;
          if (!intents)
            return Response.json({
              rows: [row()],
              totals: totals(),
              next: null,
              marker: `100.${++marker}`,
            });
          manual = false;
          marks.push(intents.map((i) => i.message_id));
          for (const i of intents)
            through = Math.max(
              through,
              arrived.findIndex(({ id }) => id === i.message_id),
            );
          return Response.json({
            outcomes: intents.map(() => ({ status: "applied" })),
            rows: [row()],
          });
        },
      },
    },
  );
  return {
    ...h,
    arrived,
    marks,
    relayUnread,
    markUnreadElsewhere() {
      manual = true;
    },
    row: () =>
      [...(h.session.relayActivity?.snapshot().rows.values() ?? [])][0],
  };
}

/** A connected session with `first` read at the bottom, and `dwell`: shown
 * `shown`, then caught up through `id`. The reconnect read waits a random
 * 0-10 s: it is kept past the dwell, so a replayed message is not on the row
 * yet when the reader catches up. */
async function readAtBottom() {
  vi.useFakeTimers();
  const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
  onTestFinished(() => random.mockRestore());
  const peer = keypair();
  const now = Math.floor(Date.now() / 1000);
  const first = message(peer, CHANNEL, "first", now - 100);
  const h = arrivalSession(first, peer);
  h.session.channels.ensureList();
  await h.session.unread.ensure();
  h.receive([first], { phase: "live", channelId: CHANNEL });
  h.state({ status: "connected", routes: [] });
  h.establish(undefined, { route: "membership", continuous: false });
  await vi.advanceTimersByTimeAsync(20_000);
  async function dwell(id: string, shown = [id]) {
    const reading = h.session.unread.reading(CHANNEL);
    reading.view(shown, () => true);
    await vi.advanceTimersByTimeAsync(300);
    expect(await reading.catchUp(id)).toBe(true);
    await reading.observe(shown);
    reading.dispose();
  }
  await dwell(first.id);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(h.row()?.unread).toBe(false);
  return { ...h, peer, now, first, dwell };
}

it.each([
  ["live", "post"],
  ["replay", "post"],
  ["live", "also sent to channel"],
  ["replay", "also sent to channel"],
] as const)(
  "a message read at the bottom is marked read on the relay (%s, %s)",
  async (phase, kind) => {
    const h = await readAtBottom();
    // The next message arrives while the reader sits at the bottom.
    const next = message(
      h.peer,
      CHANNEL,
      "next",
      h.now - 10,
      kind === "post"
        ? []
        : [
            ["e", h.first.id, "", "reply"],
            ["broadcast", "1"],
          ],
    );
    h.arrived.push(next);
    if (phase === "replay") {
      h.state({ status: "retrying", routes: [] });
      h.state({ status: "connected", routes: [] });
    }
    h.receive([next], { phase, channelId: CHANNEL });
    if (phase === "replay")
      h.establish(undefined, { route: "membership", continuous: true });
    // Its row mounts, so the timeline dwells once. The channel's catch-up
    // message is its newest top-level post.
    const bottom = kind === "post" ? next.id : h.first.id;
    await h.dwell(bottom, [h.first.id, next.id]);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(h.row()?.preview?.id).toBe(next.id);
    expect(h.row()?.unread).toBe(false);
    // Staying at the bottom after a fresh list read sends no more marks.
    const sent = h.marks.length;
    await h.dwell(bottom, [h.first.id, next.id]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.marks).toHaveLength(sent);
    // Once that read is old, rereading writes once, not on every dwell, and
    // only the catch-up message: the relay already has the rest.
    for (let at = 0; at < 5; at++) await h.dwell(bottom, [h.first.id, next.id]);
    expect(h.marks.slice(sent)).toEqual([[bottom]]);
  },
);

it.each(["after a reconnect", "on the same connection"] as const)(
  "rereading marks a channel marked unread on another device %s",
  async (when) => {
    const h = await readAtBottom();
    if (when === "after a reconnect")
      h.state({ status: "retrying", routes: [] });
    h.markUnreadElsewhere();
    if (when === "after a reconnect") {
      h.state({ status: "connected", routes: [] });
      h.establish(undefined, { route: "membership", continuous: true });
    } else await vi.advanceTimersByTimeAsync(10_000);
    // Before the next list read, the row still lists read.
    await h.dwell(h.first.id);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.relayUnread()).toBe(false);
  },
);

const ROOT = hex("c");
/** A saved list of conversations whose messages no local read returned, on a
 * relay that applies every mark. */
function unheld(
  rows: ReturnType<typeof conversationRow>[],
  quietAgents?: QuietAgentRegistry,
  viewer = keypair(),
) {
  const query = vi.fn(async (_filters: readonly ReadFilter[]) => []);
  type Mark = {
    type: string;
    target: { channel_id: string; root_id?: string };
    message_id?: string;
  };
  const marks: Mark[] = [];
  const relay = {
    /** Every mark, or those for one message. */
    refuses: false as boolean | string,
    fails: false,
    offline: false,
    /** Holds a list read until it resolves with the rows to answer. */
    page: undefined as Promise<typeof rows> | undefined,
  };
  const requests = { read: 0, write: 0 };
  const activityApi: ActivityApiHost = {
    async request(_path, body) {
      requests[body === undefined ? "read" : "write"]++;
      if (relay.offline) return new Response(null, { status: 503 });
      if (body === undefined)
        return Response.json({
          rows: (await relay.page) ?? [],
          totals: null,
          marker: "100.6",
        });
      const { intents } = body as { intents: Mark[] };
      marks.push(...intents);
      if (relay.fails) return new Response(null, { status: 503 });
      const refused = ({ message_id }: Mark) =>
        relay.refuses === true || relay.refuses === message_id;
      const kept = intents.filter((intent) => !refused(intent));
      const echoed = kept.flatMap(({ type, target, message_id }) =>
        rows
          .filter(({ id }) => id === (target.root_id ?? target.channel_id))
          .map((row) => ({
            ...row,
            // Reading one message, or up to an older one, leaves its row as
            // it was.
            unread:
              type === "mark_read" ||
              (type === "mark_through" &&
                message_id !== (row.preview as { id: string }).id)
                ? row.unread
                : type === "mark_unread",
          })),
      );
      return Response.json({
        outcomes: intents.map((intent) =>
          refused(intent) ? "blocked" : "applied",
        ),
        rows: echoed,
      });
    },
  };
  const storage = memoryStorage(
    { v: 1, marker: "100.5", rows, totals: totals() },
    CARRIED_FLAGS,
  );
  const h = setup(
    storage,
    "on",
    keypair(),
    viewer,
    {
      query,
      activityApi,
      ...(quietAgents ? { scope: "https://relay.test" } : {}),
    },
    undefined,
    quietAgents,
  );
  for (const [id, ...types] of [
    [DM, "dm"],
    ["read-dm", "dm"],
    ["chat", "stream", "buzz.solo"],
  ] as const)
    h.receive([
      roster(h.relayKey, id, [h.viewer.pubkey], 10),
      metadata(
        h.relayKey,
        id,
        id,
        10,
        types.map((type) => ["t", type]),
      ),
    ]);
  const items = () => h.session.unread.inbox().items;
  const saved = () => JSON.stringify(storage.value ?? null);
  return { ...h, query, marks, relay, requests, items, saved };
}

it("Activity lists the relay's unread conversations whose messages are not held, and reads them there", async () => {
  const h = unheld([
    conversationRow(DM, {
      kind: "dm",
      preview: hex("1"),
      text: "quiet hello",
      createdAt: 14,
    }),
    conversationRow("read-dm", { kind: "dm", unread: false, text: "read" }),
    conversationRow("chat", {
      kind: "solo",
      preview: hex("2"),
      text: "quiet result",
      createdAt: 13,
    }),
    threadRow(ROOT, CHANNEL, { preview: hex("3"), text: "quiet answer" }),
  ]);
  await h.session.unread.ensure();
  const thread = { kind: "thread", channelId: CHANNEL, rootId: ROOT };
  expect(h.items()).toMatchObject([
    { target: thread, preview: "quiet answer", unreadCount: 1 },
    { channelId: DM, preview: "quiet hello", unreadCount: 1 },
    { channelId: "chat", preview: "quiet result", timeline: true },
  ]);
  expect(h.items()).toBe(h.items());

  const [reply, , chat] = h.items();
  if (!reply || !chat) throw new Error("not listed");
  await h.session.unread.markReadThrough(reply.readThrough);
  await h.session.unread.markTimelineRead("chat", chat.messageIds);
  await h.session.unread.prepareChannelRead(DM)();
  await vi.waitFor(() =>
    expect(h.marks).toEqual(
      expect.arrayContaining(
        [
          [{ channel_id: CHANNEL, root_id: ROOT }, hex("3")],
          [{ channel_id: "chat" }, hex("2")],
          [{ channel_id: DM }, hex("1")],
        ].map(([target, message_id]) => ({
          type: "mark_through",
          target,
          message_id,
        })),
      ),
    ),
  );
  // They stay in place once read, like other read conversations.
  expect(h.items().map(hasUnread)).toEqual([false, false, false]);
  await h.session.unread.markUnreadLocal(chat.target);
  await h.session.unread.markUnreadLocal(reply.target);
  expect(h.items().map(hasUnread)).toEqual([true, false, true]);
  expect(h.query.mock.calls.flat(2).filter(({ ids }) => ids)).toEqual([]);
});

it("Activity shows the relay's newer message on a conversation held only in part", async () => {
  const h = unheld([
    conversationRow(DM, {
      kind: "dm",
      preview: hex("1"),
      text: "missed while asleep",
      createdAt: 30,
    }),
  ]);
  const held = message(h.peer, DM, "held", 20);
  h.receive([held]);
  await h.session.unread.ensure();
  expect(h.items()).toMatchObject([
    {
      preview: "missed while asleep",
      messageId: held.id,
      messageIds: [held.id, hex("1")],
      unreadCount: 2,
      moreUnread: { count: 1, senders: [{ authorId: h.peer.pubkey }] },
    },
  ]);
  // Once the message itself arrives, it is counted once.
  h.receive([message(h.peer, DM, "newer still", 31)], {
    phase: "live",
    channelId: DM,
  });
  expect(h.items()).toMatchObject([{ preview: "newer still", unreadCount: 2 }]);
});

it.each([
  ["in a row of its own", true],
  ["in the relay's row", false],
])(
  "Activity shows a held reply whose thread's first message is missing once, %s, and reads it",
  async (_, tagged) => {
    const viewer = keypair();
    const reply = message(keypair(), CHANNEL, "answer", 20, [
      ["e", ROOT, "", "reply"],
      ...(tagged ? [["p", viewer.pubkey]] : []),
    ]);
    const row = threadRow(ROOT, CHANNEL, { preview: reply.id, text: "answer" });
    // The channel's own row is read: only the thread's says it is unread.
    const read = conversationRow(CHANNEL, { unread: false });
    const h = unheld([read, row], undefined, viewer);
    h.receive([reply]);
    await h.session.unread.ensure();
    const [item, ...others] = h.items();
    expect(item).toMatchObject({ preview: "answer", messageId: reply.id });
    expect(h.items().map(hasUnread)).toEqual([true]);
    expect(others).toEqual([]);
    await h.session.unread.markReadThrough(item?.readThrough ?? []);
    await vi.waitFor(() =>
      expect(h.marks.at(-1)).toMatchObject({
        type: "mark_through",
        target: { root_id: ROOT },
        message_id: reply.id,
      }),
    );
    expect(h.items().map(hasUnread)).toEqual([false]);
    // Undo and Mark as unread go to the relay alone, and show here.
    if (!item) throw new Error("not listed");
    await h.session.unread.markUnreadLocal(item.target);
    await vi.waitFor(() => expect(h.items().map(hasUnread)).toEqual([true]));
    // So does a read the relay refuses.
    h.relay.refuses = true;
    const again = () =>
      h.session.unread.markReadThrough(h.items()[0]?.readThrough ?? []);
    await expect(again()).rejects.toThrow("hasn't saved");
    expect(h.items().map(hasUnread)).toEqual([true]);
    h.relay.refuses = false;
    await again();
    expect(h.items().map(hasUnread)).toEqual([false]);
  },
);

it("a mention whose thread's first message is missing keeps its own read state, and one mark reads the thread up to it", async () => {
  const viewer = keypair();
  const peer = keypair();
  const root = message(peer, CHANNEL, "first", 10);
  const tagged = message(peer, CHANNEL, "tagged", 20, [
    ["e", root.id, "", "reply"],
    ["p", viewer.pubkey],
  ]);
  // Someone's newer reply is unread behind the viewer's own latest one.
  const row = threadRow(root.id, CHANNEL, { preview: hex("3"), text: "mine" });
  Object.assign(row.preview as object, { pubkey: viewer.pubkey });
  const h = unheld(
    [conversationRow(CHANNEL, { unread: false }), row],
    undefined,
    viewer,
  );
  h.receive([tagged]);
  await h.session.unread.ensure();
  const mention = () => {
    const found = h.items()[0]?.mention;
    if (!found) throw new Error("no mention");
    return found;
  };
  const read = () => h.session.unread.markReadThrough(mention().readThrough);
  expect(hasUnread(mention())).toBe(true);
  await read();
  expect(h.marks).toEqual([
    {
      type: "mark_through",
      target: { channel_id: CHANNEL, root_id: root.id },
      message_id: tagged.id,
    },
  ]);
  expect(h.items().map(hasUnread)).toEqual([true]);
  expect(hasUnread(mention())).toBe(false);

  await h.session.unread.markUnreadLocal(mention().target);
  expect(hasUnread(mention())).toBe(true);
  expect(h.items()).toMatchObject([{ rootUnknown: true }]);
  await read();
  expect(hasUnread(mention())).toBe(false);
  await h.session.unread.markUnreadLocal(mention().target);
  h.receive([root]);
  expect(hasUnread(mention())).toBe(true);
});

it("Activity shows a thread whose first message is missing once when the relay previews another reply", async () => {
  const viewer = keypair();
  const h = unheld(
    [threadRow(ROOT, CHANNEL, { preview: hex("3"), text: "newer" })],
    undefined,
    viewer,
  );
  h.receive([
    message(h.peer, CHANNEL, "tagged", 20, [
      ["e", ROOT, "", "reply"],
      ["p", viewer.pubkey],
    ]),
  ]);
  await h.session.unread.ensure();
  const [item, ...others] = h.items();
  expect(item).toMatchObject({ preview: "newer", unreadCount: 2 });
  expect(others).toEqual([]);
  await h.session.unread.markReadThrough(item?.readThrough ?? []);
  expect(h.items().map(hasUnread)).toEqual([false]);
});

it("Activity shows one item for a thread whose first message is missing, with every held reply, until the relay reads it", async () => {
  const viewer = keypair();
  const peer = keypair();
  const reply = (text: string, at: number, tagged: boolean) =>
    message(peer, CHANNEL, text, at, [
      ["e", ROOT, "", "reply"],
      ...(tagged ? [["p", viewer.pubkey]] : []),
    ]);
  const replies = [
    reply("first", 20, true),
    reply("second", 21, true),
    reply("third", 22, false),
  ];
  const latest = replies[2]?.id as string;
  const h = unheld(
    [
      conversationRow(CHANNEL, { unread: false }),
      threadRow(ROOT, CHANNEL, { preview: latest, text: "third" }),
    ],
    undefined,
    viewer,
  );
  h.receive(replies);
  await h.session.unread.ensure();
  expect(h.items()).toMatchObject([
    {
      target: { kind: "thread", rootId: ROOT },
      preview: "third",
      messageId: replies[0]?.id,
      messageIds: replies.map(({ id }) => id),
      unreadCount: 3,
      mention: { unreadCount: 2 },
    },
  ]);
  await h.session.unread.markReadThrough(h.items()[0]?.readThrough ?? []);
  expect(h.marks.at(-1)).toMatchObject({
    type: "mark_through",
    message_id: latest,
  });
  expect(h.items().map(hasUnread)).toEqual([false]);
});

it("Activity keeps one item for a held reply when the relay lists its thread later", async () => {
  const viewer = keypair();
  const rows: ReturnType<typeof threadRow>[] = [];
  const h = unheld(rows, undefined, viewer);
  h.receive([
    message(h.peer, CHANNEL, "tagged", 20, [
      ["e", ROOT, "", "reply"],
      ["p", viewer.pubkey],
    ]),
  ]);
  await h.session.unread.ensure();
  const [held] = h.items();
  expect(held).toMatchObject({ preview: "tagged" });
  rows.push(threadRow(ROOT, CHANNEL, { preview: hex("3"), text: "newer" }));
  await h.session.unread.markReadThrough(held?.readThrough ?? []);
  await vi.waitFor(() =>
    expect(h.items()).toMatchObject([{ preview: "newer" }]),
  );
});

it("reading a DM whose message is not held fails unless the relay applies it, and sends its marks together", async () => {
  const viewer = keypair();
  const root = message(viewer, DM, "mine", 12);
  const reply = message(keypair(), DM, "held", 20, [
    ["e", root.id, "", "reply"],
  ]);
  const h = unheld(
    [
      conversationRow(DM, { kind: "dm", preview: hex("1"), text: "hello" }),
      threadRow(root.id, DM, { preview: reply.id, text: "held" }),
    ],
    undefined,
    viewer,
  );
  h.receive([root, reply]);
  await h.session.unread.ensure();
  h.relay.refuses = true;
  const read = h.session.unread.prepareChannelRead(DM);
  await expect(read()).rejects.toThrow("hasn't saved");
  expect(h.items().map(hasUnread)).toEqual([true]);
  // The held reply is read here whatever the relay says of its mark.
  h.relay.refuses = reply.id;
  h.marks.length = h.requests.write = 0;
  await read();
  expect(h.marks.map(({ message_id }) => message_id)).toEqual(
    expect.arrayContaining([hex("1"), reply.id]),
  );
  expect(h.requests.write).toBe(1);
});

it("a DM read the relay takes only on a later try leaves its messages read", async () => {
  const h = unheld([
    conversationRow(DM, { kind: "dm", preview: hex("1"), text: "hello" }),
  ]);
  h.receive([message(h.peer, DM, "held", 20)]);
  await h.session.unread.ensure();
  expect(h.items()).toMatchObject([{ unreadCount: 2 }]);
  vi.useFakeTimers();
  h.relay.fails = true;
  await expect(h.session.unread.prepareChannelRead(DM)()).rejects.toThrow(
    "hasn't saved",
  );
  h.relay.fails = false;
  await vi.advanceTimersByTimeAsync(2_000);
  expect(h.items().map(hasUnread)).toEqual([false]);
  const at = Math.floor(Date.now() / 1000) + 1;
  h.receive([message(h.peer, DM, "next", at)], {
    phase: "live",
    channelId: DM,
  });
  expect(h.items()).toMatchObject([{ preview: "next", unreadCount: 1 }]);
});

it("repeating a mark that is still waiting sends it once", async () => {
  const h = unheld([
    threadRow(ROOT, CHANNEL, { preview: hex("3"), text: "answer" }),
  ]);
  await h.session.unread.ensure();
  const read = () =>
    h.session.unread.markReadThrough(h.items()[0]?.readThrough ?? []);
  vi.useFakeTimers();
  h.relay.fails = true;
  await expect(read()).rejects.toThrow("hasn't saved");
  await expect(read()).rejects.toThrow("hasn't saved");
  expect(h.marks).toHaveLength(1);
  h.relay.fails = false;
  await vi.advanceTimersByTimeAsync(2_000);
  expect(h.marks).toHaveLength(2);
  expect(h.items().map(hasUnread)).toEqual([false]);
});

it("Activity shows a thread unread for a late reply its author's clock made older", async () => {
  const viewer = keypair();
  const root = message(viewer, CHANNEL, "mine", 12);
  const row = threadRow(root.id, CHANNEL, { preview: hex("3"), text: "late" });
  Object.assign(row.preview as object, { created_at: 5 });
  const h = unheld([row], undefined, viewer);
  const reply = message(h.peer, CHANNEL, "read here", 20, [
    ["e", root.id, "", "reply"],
  ]);
  h.receive([root, reply]);
  await h.session.unread.ensure();
  const target = {
    kind: "thread" as const,
    channelId: CHANNEL,
    rootId: root.id,
  };
  h.relay.refuses = true;
  await h.session.unread.markThrough(target, reply.id);
  await vi.waitFor(() =>
    expect(h.items()).toMatchObject([{ preview: "read here", unreadCount: 1 }]),
  );
  h.relay.refuses = false;
  const [item] = h.items();
  // Reading it covers the late reply, which arrived last.
  await h.session.unread.markReadThrough(item?.readThrough ?? []);
  expect(h.marks.at(-1)).toMatchObject({ message_id: hex("3") });
  expect(h.items().map(hasUnread)).toEqual([false]);
});

it("Activity leaves out a relay thread the viewer unfollowed", async () => {
  const h = unheld([
    threadRow(ROOT, CHANNEL, { preview: hex("3"), text: "unfollowed" }),
    conversationRow(DM, { kind: "dm", preview: hex("1"), text: "hi" }),
  ]);
  await h.session.unread.ensure();
  expect(h.items()).toHaveLength(2);
  // Listed by the relay, it is followed though nothing of it is held here.
  expect(h.session.unread.following(CHANNEL, ROOT)).toBe(true);
  expect(h.session.unread.following(CHANNEL, hex("9"))).toBe(false);
  await h.session.unread.follow(CHANNEL, ROOT, false);
  expect(h.session.unread.following(CHANNEL, ROOT)).toBe(false);
  expect(h.items().map(({ preview }) => preview)).toEqual(["hi"]);
});

it.each([
  ["hi ||", "hi [Spoiler]"],
  ["Use `a || b`, secret: ||", "Use a || b, secret: [Spoiler]"],
  ["Type \\|| then ||", "Type || then [Spoiler]"],
  ["`a || b` or `c || d`, ||", "a || b or c || d, [Spoiler]"],
])("Activity never shows a spoiler the relay cut: %s", async (start, shown) => {
  const text = start.padEnd(256, "s");
  const h = unheld([
    conversationRow(DM, { kind: "dm", preview: hex("1"), text }),
  ]);
  await h.session.unread.ensure();
  expect(
    h
      .items()
      .map(({ preview, previewCut }) =>
        plainText(preview, { truncated: !!previewCut }),
      ),
  ).toEqual([shown]);
});

it("Activity shows a listed row's newer message once the relay sends it", async () => {
  const rows = [threadRow(ROOT, CHANNEL, { preview: hex("3"), text: "first" })];
  const h = unheld(rows);
  await h.session.unread.ensure();
  expect(h.items()).toMatchObject([{ preview: "first" }]);
  rows[0] = threadRow(ROOT, CHANNEL, { preview: hex("4"), text: "second" });
  await h.session.unread.markUnreadLocal({
    kind: "thread",
    channelId: CHANNEL,
    rootId: ROOT,
  });
  await vi.waitFor(() =>
    expect(h.items()).toMatchObject([{ preview: "second" }]),
  );
});

it("Activity leaves out a quiet agent's listed thread, also after its channel leaves the quiet list or its message loads", async () => {
  const agent = keypair();
  const built = message(agent, CHANNEL, "built", 20, [
    ["e", ROOT, "", "reply"],
  ]);
  const row = threadRow(ROOT, CHANNEL, { preview: built.id, text: "built" });
  let conversations = [{ channelId: CHANNEL }];
  let listChanged = () => {};
  const quiet = createQuietAgentRegistry({
    snapshot: () => [
      Object.freeze({
        id: "conversations",
        key: "ci/conversations",
        pluginId: "ci",
        revision: "1",
        conversations: () => conversations,
        mentionsOfMe: () => "quiet" as const,
        subscribe: (listener: () => void) => {
          listChanged = listener;
          return () => {};
        },
      }),
    ],
    subscribe: () => () => {},
  });
  onTestFinished(() => quiet.dispose());
  Object.assign(row.preview as object, { pubkey: agent.pubkey });
  const h = unheld([row], quiet);
  h.receive([metadata(h.relayKey, CHANNEL, "ci", 11, [["t", "stream"]])]);
  await h.session.unread.ensure();
  expect(h.items()).toMatchObject([{ preview: "built" }]);
  h.receive([
    signed(agent, {
      kind: 0,
      created_at: 5,
      content: JSON.stringify({ name: "Builder", is_agent: true }),
      tags: [],
    }),
  ]);
  // A message in another conversation is enough to look again.
  h.receive([message(h.peer, DM, "hi", 20)]);
  expect(h.items().map(({ preview }) => preview)).toEqual(["hi"]);
  conversations = [];
  listChanged();
  h.receive([message(h.peer, CHANNEL, "chatter", 21)]);
  expect(h.items().map(({ preview }) => preview)).toEqual(["hi"]);
  // Losing another channel indexes every message again.
  h.receive([roster(h.relayKey, DM, [h.peer.pubkey], 50)]);
  expect(h.items()).toEqual([]);
  h.receive([built]);
  expect(h.items()).toEqual([]);
});

it("Activity shows a DM's unread main chat and thread as one row that counts both", async () => {
  const rows = [
    threadRow(ROOT, DM, { preview: hex("3"), text: "in the thread" }),
    conversationRow(DM, {
      kind: "dm",
      preview: hex("1"),
      text: "in the chat",
      createdAt: 14,
    }),
  ];
  const h = unheld(rows);
  await h.session.unread.ensure();
  expect(h.items()).toMatchObject([
    {
      preview: "in the thread",
      messageId: hex("1"),
      messageIds: [hex("1"), hex("3")],
      unreadCount: 2,
      moreUnread: { count: 1, senders: [{ authorId: OTHER }] },
    },
  ]);
  expect(h.items()[0]).not.toHaveProperty("threadOnly");
});

it.each([
  ["both rows are", true],
  ["only its thread is", false],
])(
  "Activity counts a DM thread reply also sent to the main chat once when %s unread, and reads it",
  async (_, unread) => {
    const reply = { preview: hex("3"), text: "in both" };
    const h = unheld([
      conversationRow(DM, { kind: "dm", unread, createdAt: 13, ...reply }),
      threadRow(ROOT, DM, reply),
    ]);
    await h.session.unread.ensure();
    const [item] = h.items();
    expect(item).toMatchObject({ messageIds: [hex("3")], unreadCount: 1 });
    expect(item).not.toHaveProperty("moreUnread");
    expect(!!item?.threadOnly).toBe(!unread);
    expect(item?.thread).toBe(true);
    await h.session.unread.prepareChannelRead(DM)();
    expect(h.items().map(hasUnread)).toEqual([false]);
    expect(h.marks.some(({ target }) => target.root_id === ROOT)).toBe(true);
  },
);

it("Activity opens a DM's main chat when only its unread thread reply is held", async () => {
  const h = unheld([
    conversationRow(DM, {
      kind: "dm",
      preview: hex("1"),
      text: "in the chat",
      createdAt: 14,
    }),
  ]);
  const root = message(h.viewer, DM, "mine", 12);
  const reply = message(h.peer, DM, "in the thread", 20, [
    ["e", root.id, "", "root"],
    ["e", root.id, "", "reply"],
  ]);
  h.receive([root, reply]);
  await h.session.unread.ensure();
  expect(h.items()).toMatchObject([
    {
      preview: "in the thread",
      messageId: reply.id,
      unreadCount: 2,
      moreUnread: { count: 1, senders: [{ authorId: OTHER }] },
    },
  ]);
  expect(h.items()[0]).not.toHaveProperty("threadOnly");
});

it.each(["live", "replay"] as const)(
  "Activity forgets a listed message's text once a %s deletion arrives or its channel is lost, and lists the channel again when it is back",
  async (phase) => {
    const h = unheld([
      threadRow(ROOT, CHANNEL, { preview: hex("3"), text: "deleted text" }),
      conversationRow(DM, { kind: "dm", preview: hex("1"), text: "lost text" }),
      conversationRow("chat", {
        kind: "solo",
        preview: hex("2"),
        text: "kept",
      }),
    ]);
    await h.session.unread.ensure();
    expect(h.items()).toHaveLength(3);
    h.receive(
      [
        signed(h.peer, {
          kind: 5,
          created_at: 40,
          content: "",
          tags: [
            ["h", CHANNEL],
            ["e", hex("3")],
            ["k", "9"],
          ],
        }),
      ],
      { phase, channelId: CHANNEL },
    );
    expect(h.items().map(({ preview }) => preview)).not.toContain(
      "deleted text",
    );
    expect(h.saved()).toContain("lost text");
    expect(h.saved()).not.toContain("deleted text");

    // Lets the read in flight finish.
    await new Promise((done) => setTimeout(done));
    h.relay.offline = true;
    h.receive([roster(h.relayKey, DM, [h.peer.pubkey], 50)]);
    expect(h.items().map(({ preview }) => preview)).toEqual(["kept"]);
    expect(h.saved()).not.toContain("lost text");

    // It is back before any read succeeds.
    h.receive([roster(h.relayKey, DM, [h.viewer.pubkey, h.peer.pubkey], 60)]);
    await vi.waitFor(() =>
      expect(h.items().map(({ preview }) => preview)).toContain("lost text"),
    );
  },
);

it("a reconnect that replays deletions of listed messages reads the list once", async () => {
  const h = unheld([
    conversationRow(DM, { kind: "dm", preview: hex("1"), text: "one" }),
    threadRow(ROOT, CHANNEL, { preview: hex("3"), text: "two" }),
  ]);
  await h.session.unread.ensure();
  vi.useFakeTimers();
  await vi.advanceTimersByTimeAsync(0);
  h.requests.read = 0;
  h.receive(
    [
      [DM, hex("1")],
      [CHANNEL, hex("3")],
    ].map(([channelId = "", id = ""]) =>
      signed(h.peer, {
        kind: 5,
        created_at: 40,
        content: "",
        tags: [
          ["h", channelId],
          ["e", id],
        ],
      }),
    ),
    { phase: "replay", channelId: CHANNEL },
  );
  h.establish(undefined, { route: "membership", continuous: true });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(h.saved()).not.toMatch(/"(one|two)"/);
  expect(h.requests.read).toBe(1);
});

it.each([
  ["replaces its preview", { preview: hex("2"), text: "next" }, 1],
  ["still previews it", { preview: hex("1"), text: "one" }, 2],
  ["leaves its row out", undefined, 2],
])(
  "a deletion replayed during the reconnect's read is read again only if needed: the answer %s",
  async (_, answer, reads) => {
    const h = unheld([
      conversationRow(DM, { kind: "dm", preview: hex("1"), text: "one" }),
    ]);
    await h.session.unread.ensure();
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(0);
    /** The reads made when `id`'s deletion is replayed during a reconnect's. */
    const readsFor = async (id: string, rows: typeof listed) => {
      h.requests.read = 0;
      let respond = () => {};
      h.relay.page = new Promise((resolve) => {
        respond = () => resolve(rows);
      });
      h.establish(undefined, { route: "membership", continuous: false });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.requests.read).toBe(1);
      h.relay.page = undefined;
      h.receive(
        [
          signed(h.peer, {
            kind: 5,
            created_at: 40,
            content: id,
            tags: [
              ["h", DM],
              ["e", id],
            ],
          }),
        ],
        { phase: "replay", channelId: DM },
      );
      expect(h.saved()).not.toContain('"one"');
      respond();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(h.saved()).not.toContain('"one"');
      return h.requests.read;
    };
    const listed = answer
      ? [conversationRow(DM, { kind: "dm", ...answer })]
      : [];
    expect(await readsFor(hex("1"), listed)).toBe(reads);
    // The row may still name the deleted message: another's deletion is not
    // a reason to ask again.
    expect(await readsFor(hex("9"), [])).toBe(1);
  },
);

it("a relay-only read fails unless the relay applies it, and is refused after a newer Mark as unread, a lost channel or a thread listed elsewhere", async () => {
  const h = unheld([
    threadRow(ROOT, CHANNEL, { preview: hex("3"), text: "answer" }),
  ]);
  await h.session.unread.ensure();
  const { unread } = h.session;
  const step = (channelId: string) => ({
    target: { kind: "thread" as const, channelId, rootId: ROOT },
    messageId: hex("3"),
  });
  expect(() => unread.prepareReadThrough([step(DM)])).toThrow();

  h.relay.refuses = true;
  await expect(unread.markReadThrough([step(CHANNEL)])).rejects.toThrow(
    "hasn't saved",
  );
  h.relay.refuses = false;
  h.marks.length = 0;

  const [older] = unread.prepareReadThrough([step(CHANNEL)]);
  await unread.markUnreadLocal(step(CHANNEL).target);
  await expect(older?.()).rejects.toThrow("Marked unread");
  const [newer] = unread.prepareReadThrough([step(CHANNEL)]);
  h.receive([roster(h.relayKey, CHANNEL, [h.peer.pubkey], 50)]);
  await expect(newer?.()).rejects.toThrow();
  expect(h.marks.map(({ type }) => type)).toEqual(["mark_unread"]);
});
