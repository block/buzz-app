import { afterEach, expect, it, vi } from "vitest";
import {
  decodeReadState,
  signReadState,
  // @ts-expect-error The production Node codec, with disposable identities.
} from "../../browser-host/read-state.mjs";
import type { AgentHandle } from "../features/agents/service";
import { appClient } from "./app-client";
import type { Context } from "./client";
import {
  applied,
  conversationRow,
  memoryStorage,
  scriptedRelay,
  threadRow,
  totals,
} from "../features/relay/activity-relay-fixture";
import {
  eventDto,
  type ReadFilter,
  type RelayEvent,
} from "../features/relay/events";
import { SOLO_LABEL } from "../features/solo/labels";
import { hasUnread } from "../features/relay/inbox";
import { matchesEvent } from "../features/relay/projection";
import type { ReadStateSigning } from "../features/relay/read-state-host";
import {
  newReadJournal,
  readJournal,
  type ReadJournal,
} from "../features/relay/read-state-storage";
import {
  markOwnerMessageRead,
  type MarkReadTarget,
} from "../features/relay/mark-read";
import { createRelaySession } from "../features/relay/session";
import { keypair, message, metadata, roster } from "../features/relay/testing";
import { callSessionTool } from "./session-tools";

const sessions: ReturnType<typeof createRelaySession>[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
});

/** The owner's app with a real session, whose relay holds `stored`. */
function setup(
  saved?: { unread: string; load: Promise<void> },
  activityRelay = scriptedRelay(),
  kind?: "solo" | "dm",
  owner = keypair(),
  agent = keypair(),
) {
  const relay = keypair();

  let journal: ReadJournal | undefined = saved && {
    ...newReadJournal(),
    revision: 1,
    localUnread: { [`msg:${saved.unread}`]: 1 },
  };
  const fetched: string[] = [];
  let hold: Promise<void> | undefined;
  const stored: RelayEvent[] = [];
  const query = (filters: readonly ReadFilter[]) =>
    stored.filter((event) =>
      filters.some((filter) => matchesEvent(event, filter)),
    );
  let receive: (events: readonly RelayEvent[]) => void = () => {};
  const created = createRelaySession(
    {
      viewer: owner.pubkey,
      relayAuthor: relay.pubkey,
      query: async (filters: readonly ReadFilter[]) => {
        const ids = filters.flatMap((filter) => filter.ids ?? []);
        if (!ids.length) return [];
        fetched.push(...ids);
        if (hold) await hold;
        return query(filters);
      },
      media: () => undefined,
      activityApi: activityRelay.host,
      readState: {
        decode: async (events: readonly RelayEvent[]) =>
          decodeReadState(events, owner.secret),
        sign: async (intent: ReadStateSigning) =>
          signReadState(intent, owner.secret),
        publish: async () => {},
      },
      subscribe(callbacks) {
        receive = callbacks.receive;
        return { update() {}, retry() {}, dispose() {} };
      },
    },
    {
      readStateFloor: () => 0,
      activityMode: "on",
      activityStorage: memoryStorage(
        { v: 1, marker: "100.5", rows: [], totals: totals() },
        { v: 1, carried: true, mutesMoved: true },
      ),
      readPublisherLock: async (_signal, work) => work(),
      readStateStorage: {
        capture: async () => structuredClone(journal),
        async update(change) {
          if (saved) await saved.load;
          journal = readJournal(change(journal), owner.pubkey);
          return journal;
        },
        close() {},
      },
    },
  );
  sessions.push(created);
  const { session } = created;
  const id = "news";
  receive([
    roster(relay, id, [owner.pubkey, agent.pubkey], 10),
    metadata(
      relay,
      id,
      id,
      10,
      !kind
        ? []
        : kind === "dm"
          ? [["t", "dm"]]
          : [
              ["t", "stream"],
              ["t", SOLO_LABEL],
            ],
    ),
  ]);
  const client = appClient(
    {
      owner: owner.pubkey,
      pubkey: agent.pubkey,
      key: agent.pubkey,
      relay: "wss://community.example",
      markRead: (
        target: MarkReadTarget,
        check: () => void,
        signal?: AbortSignal,
      ) =>
        markOwnerMessageRead(
          session,
          owner.pubkey,
          target,
          (id) =>
            session.channels.get?.(id)?.members?.includes(agent.pubkey) ===
            true,
          check,
          signal,
        ),
    } as unknown as AgentHandle,
    { read: vi.fn(), memories: vi.fn() },
  );
  return {
    owner,
    agent,
    session,
    fetched,
    removeAgent() {
      receive([roster(relay, "news", [owner.pubkey], 40)]);
    },
    holdReads(until: Promise<void>) {
      hold = until;
    },
    /** Reaches the owner's app live, and stays on the relay. */
    post(...events: RelayEvent[]) {
      stored.push(...events.map(eventDto));
      receive(events);
    },
    /** On the relay, but not held by the owner's app. */
    store: (...events: RelayEvent[]) =>
      void stored.push(...events.map(eventDto)),
    /** What the owner's other devices learn from the relay. */
    sent: () => activityRelay.writes().map(({ body }) => body),
    unread: (id: string) => session.unread.attention("news", id).unread,
    /** Activity's unread rows: how many unread, and the first one opened. */
    activity: () =>
      session.unread
        .inbox()
        .items.filter(hasUnread)
        .map(({ unreadCount, messageId }) => [unreadCount, messageId]),
    mark: (target: string, context: Context = {}) =>
      callSessionTool(client, context, "mark_read", {
        message_url: `buzz://message?channel=news&id=${target}`,
      }),
  };
}
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const reply = (root: string, parent = root) =>
  parent === root
    ? [["e", root, "", "reply"]]
    : [
        ["e", root, "", "root"],
        ["e", parent, "", "reply"],
      ];

it("reads only the selected message, in its conversation and in Activity", async () => {
  const h = setup();
  // Marks reach the relay once the owner's saved read state is loaded.
  await h.session.unread.refresh();
  const root = message(h.owner, "news", "root", 20);
  const target = message(h.agent, "news", "a question", 21, reply(root.id));
  const nested = message(
    h.agent,
    "news",
    "under it",
    22,
    reply(root.id, target.id),
  );
  const sibling = message(h.agent, "news", "beside it", 23, reply(root.id));
  h.post(root, target, nested, sibling);
  expect(h.activity()).toEqual([[3, target.id]]);

  await h.mark(target.id);

  expect(h.unread(target.id)).toBe(false);
  expect(h.unread(nested.id)).toBe(true);
  expect(h.unread(sibling.id)).toBe(true);
  expect(h.activity()).toEqual([[2, nested.id]]);
  await vi.waitFor(() => expect(h.sent()).toHaveLength(1));
  expect(h.sent()).toMatchObject([
    {
      intents: [
        {
          type: "mark_read",
          target: { root_id: root.id },
          message_id: target.id,
        },
      ],
    },
  ]);
  // An already-read message is a success.
  await expect(h.mark(target.id)).resolves.toBe('{"status":"read"}');

  // The owner's own mark on a message wins, even one made while it loads.
  const { unread } = h.session;
  const read = gate();
  h.holdReads(read.promise);
  const marking = h.mark(sibling.id);
  await vi.waitFor(() => expect(h.fetched).toContain(sibling.id));
  await unread.markUnreadLocal({
    kind: "message",
    channelId: "news",
    messageId: sibling.id,
  });
  read.release();
  await expect(marking).resolves.toBe('{"status":"kept_unread"}');
  expect(h.unread(sibling.id)).toBe(true);
  // A mark on the whole thread outlasts reading one message in it.
  const thread = {
    kind: "thread",
    channelId: "news",
    rootId: root.id,
  } as const;
  await unread.markUnreadLocal(thread);
  await h.mark(nested.id);
  expect(h.unread(nested.id)).toBe(false);
  expect(unread.snapshot(thread).manual).toBe("local-only");
});

it("refuses the read if the agent loses channel access while the message loads", async () => {
  const h = setup();
  await h.session.unread.refresh();
  const target = message(h.agent, "news", "question", 21, [
    ["p", h.owner.pubkey],
  ]);
  h.post(target);
  const read = gate();
  h.holdReads(read.promise);
  const marking = h.mark(target.id);
  await vi.waitFor(() => expect(h.fetched).toContain(target.id));
  h.removeAgent();
  read.release();
  await expect(marking).rejects.toThrow("can't read");
  expect(h.unread(target.id)).toBe(true);
  expect(h.sent()).toEqual([]);
});

it("reads a message outside local history without a calling conversation or owner reply", async () => {
  const h = setup();
  const target = message(h.agent, "news", "a question", 21, [
    ["p", h.owner.pubkey],
  ]);
  h.store(target);
  await expect(h.mark(target.id)).resolves.toBe('{"status":"read"}');
  expect(h.session.unread.attention("news", target.id)).toMatchObject({
    status: "eligible",
    unread: false,
  });
});

it("keeps a manual unread mark still loading from disk after a restart", async () => {
  const load = gate();
  const target = message(keypair(), "news", "come back to this", 21);
  const h = setup({ unread: target.id, load: load.promise });
  h.store(target);
  const marking = h.mark(target.id);
  await vi.waitFor(() => expect(h.unread(target.id)).toBe(true));
  load.release();
  await expect(marking).resolves.toBe('{"status":"kept_unread"}');
  expect(h.unread(target.id)).toBe(true);
});

it("refuses hosted calls before looking up the message", async () => {
  const h = setup();
  const target = message(h.agent, "news", "question", 21);
  h.store(target);
  await expect(
    h.mark(target.id, { hosted: { call: "call", turn: "turn" } }),
  ).rejects.toThrow("from this connection");
  expect(h.fetched).not.toContain(target.id);
  expect(h.sent()).toEqual([]);
});

it("keeps a reply marked unread on another device", async () => {
  const relay = scriptedRelay();
  const peer = keypair();
  const root = message(peer, "news", "root", 20);
  const target = message(peer, "news", "come back", 21, reply(root.id));
  relay.read({
    rows: [{ ...threadRow(root.id, "news"), unread_from: target.id }],
    totals: totals({ thread: 1 }),
    marker: "100.6",
  });
  const h = setup(undefined, relay);
  h.store(root, target);
  await h.session.unread.refresh();
  await vi.waitFor(() =>
    expect(
      h.session.relayActivity?.snapshot().rows.get(`thread:${root.id}`)
        ?.unreadFrom,
    ).toBe(target.id),
  );
  await expect(h.mark(target.id)).resolves.toBe('{"status":"kept_unread"}');
  expect(h.sent()).toEqual([]);
});

it.each(["thread", "mention", "dm", "solo"] as const)(
  "marks only the message read when the %s row stays unread",
  async (kind) => {
    const relay = scriptedRelay();
    const owner = keypair();
    const agent = keypair();
    const root =
      kind === "thread" || kind === "mention"
        ? message(owner, "news", "root", 20)
        : undefined;
    const tags = root ? reply(root.id) : [];
    if (kind === "mention") tags.push(["p", owner.pubkey]);
    const target = message(agent, "news", "question", 21, tags);
    const row = root
      ? threadRow(root.id, "news", { preview: target.id })
      : conversationRow("news", { kind, preview: target.id });
    // Creating the session starts the first Activity read synchronously.
    relay.read({
      rows: [row],
      totals: totals({ [root ? "thread" : kind]: 1 }),
      marker: "100.6",
    });
    relay.write(applied(1, [row]));
    const h = setup(
      undefined,
      relay,
      kind === "dm" || kind === "solo" ? kind : undefined,
      owner,
      agent,
    );
    await h.session.unread.refresh();
    await vi.waitFor(() =>
      expect(h.session.relayActivity?.snapshot().rows.size).toBe(1),
    );
    if (root) h.post(root);
    h.post(target);
    expect(h.activity()).toEqual([[1, target.id]]);
    const result = await h.mark(target.id);
    await vi.waitFor(() => expect(h.sent()).toHaveLength(1));
    expect(h.sent()).toMatchObject([
      { intents: [{ type: "mark_read", message_id: target.id }] },
    ]);
    expect(h.unread(target.id)).toBe(false);
    expect(h.activity()).toHaveLength(1);
    expect(result).toBe('{"status":"read"}');
  },
);
