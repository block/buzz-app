// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useReading } from "./use-reading";
import type { RelayEvent } from "../relay/events";
import type { ReadStateSigning } from "../relay/read-state-host";
import { readJournal, type ReadJournal } from "../relay/read-state-storage";
import {
  applied,
  conversationRow,
  memoryStorage,
  scriptedRelay,
  totals,
} from "../relay/activity-relay-fixture";
import { createRelaySession } from "../relay/session";
import { keypair, message, metadata, roster } from "../relay/testing";
import {
  decodeReadState,
  signReadState,
  // @ts-expect-error Test the production Node codec with disposable identities.
} from "../../../browser-host/read-state.mjs";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const stop of stops.splice(0)) stop();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** A real unread session with one channel, and a focused 500px list. */
async function setup(
  build: (
    post: (content: string, at: number, tags?: string[][]) => RelayEvent,
    viewer: string,
  ) => RelayEvent[],
  { dm = false, activity = false } = {},
) {
  // A relay that serves `/buzz/v1`, in a build that takes unread from it.
  if (activity) vi.stubEnv("VITE_BUZZ_RELAY_V1_UNREAD", "on");
  const scripted = scriptedRelay();
  const viewer = keypair(),
    relay = keypair(),
    alice = keypair();
  let journal: ReadJournal | undefined;
  let receive: (events: readonly RelayEvent[]) => void = () => {};
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      query: async () => [],
      media: () => undefined,
      ...(activity && { activityApi: scripted.host }),
      readState: {
        decode: async (events: readonly RelayEvent[]) =>
          decodeReadState(events, viewer.secret),
        sign: async (intent: ReadStateSigning) =>
          signReadState(intent, viewer.secret),
        publish: async () => {},
      },
      subscribe(callbacks) {
        receive = callbacks.receive;
        return { update() {}, retry() {}, dispose() {} };
      },
    },
    {
      readStateFloor: () => 0,
      ...(activity && {
        activityMode: "on" as const,
        activityStorage: memoryStorage(
          {
            v: 1,
            marker: "100.5",
            rows: [conversationRow("room", { unread: true })],
            totals: totals({ channel: 1 }),
          },
          { v: 1, carried: true, mutesMoved: true },
        ),
      }),
      readStateStorage: {
        capture: async () => structuredClone(journal),
        async update(change) {
          journal = readJournal(change(journal), viewer.pubkey);
          return journal;
        },
        close() {},
      },
      readPublisherLock: async (_signal, work) => work(),
    },
  );
  stops.push(owner.dispose);
  const events = build(
    (content, at, tags) => message(alice, "room", content, at, tags),
    viewer.pubkey,
  );
  receive([
    roster(relay, "room", [viewer.pubkey], 10),
    metadata(relay, "room", "Room", 10, dm ? [["t", "dm"]] : []),
    ...events,
  ]);
  const { session } = owner;
  await session.unread.ensure();

  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const list = document.createElement("div");
  list.tabIndex = 0;
  document.body.append(list);
  list.focus();
  const box = new DOMRect(0, 0, 500, 500);
  vi.spyOn(list, "getClientRects").mockReturnValue([
    box,
  ] as unknown as DOMRectList);
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(box);
  vi.spyOn(list, "clientHeight", "get").mockReturnValue(500);
  vi.spyOn(list, "scrollHeight", "get").mockReturnValue(3000);
  return {
    /** Lays out rows in display order, each `[event, top, height]`, at the
     * list's end when `atEnd`. */
    show(
      rows: readonly (readonly [RelayEvent, number, number])[],
      atEnd = false,
    ) {
      list.scrollTop = atEnd ? 2500 : 0;
      list.replaceChildren(
        ...rows.map(([event, top, height]) => {
          const row = document.createElement("div");
          row.dataset.messageId = event.id;
          vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
            new DOMRect(0, top, 400, height),
          );
          return row;
        }),
      );
      list.dispatchEvent(new Event("scroll"));
    },
    read: (latest: RelayEvent, rootId?: string, catchUp?: RelayEvent) =>
      renderHook(useReading, {
        initialProps: {
          session,
          channelId: "room",
          rootId,
          scroller: { current: list },
          settled: { current: true },
          latestMessageId: latest.id,
          catchUpMessageId: catchUp?.id,
        },
      }),
    async dwell() {
      vi.advanceTimersToNextFrame();
      await vi.advanceTimersByTimeAsync(400);
    },
    unread: (event: RelayEvent) =>
      session.unread.attention("room", event.id).unread,
    viewing: (event: RelayEvent) =>
      session.unread.attention("room", event.id).viewing,
    session,
    relay: scripted,
    events,
  };
}

it("a latest message too tall to fit is read from its start, once it fills most of the view", async () => {
  const h = await setup((post) => [post("before", 11), post("tall", 12)]);
  const [before, tall] = h.events as [RelayEvent, RelayEvent];
  h.show([
    [before, -100, 400],
    [tall, 300, 1000],
  ]);
  h.read(tall);
  await h.dwell();
  expect(h.unread(tall)).toBe(true);
  h.show([
    [before, -360, 400],
    [tall, 40, 1000],
  ]);
  await h.dwell();
  expect(h.unread(tall)).toBe(false);
  expect(h.unread(before)).toBe(false);
  // Still viewed once read, and while a scroll waits for its frame: an alert
  // for it follows the view.
  expect(h.viewing(tall)).toBe(true);
  h.show([
    [before, -460, 400],
    [tall, -60, 1000],
  ]);
  // Rows ask while they render.
  const { result } = renderHook(() => h.viewing(tall));
  expect(result.current).toBe(true);
});

it("pausing further down a tall message the relay already has as read sends nothing more, even once it is marked unread", async () => {
  const h = await setup((post) => [post("tall", 12)], { activity: true });
  const [tall] = h.events as [RelayEvent];
  for (let i = 0; i < 3; i++) h.relay.write(applied(1));
  h.show([[tall, 40, 2000]]);
  const visit = h.read(tall);
  await h.dwell();
  await vi.waitFor(() => expect(h.relay.writes()).toHaveLength(1));
  h.show([[tall, -300, 2000]]);
  await h.dwell();
  h.show([[tall, -700, 2000]]);
  await h.dwell();
  expect(h.relay.writes()).toHaveLength(1);
  // A mark made now lasts until the reader comes back.
  await h.session.unread.markUnreadLocal({
    kind: "channel",
    channelId: "room",
  });
  h.show([[tall, -900, 2000]]);
  await h.dwell();
  const sent = () =>
    h.relay
      .writes()
      .flatMap(({ body }) => (body as { intents: { type: string }[] }).intents)
      .map(({ type }) => type);
  await vi.waitFor(() =>
    expect(sent()).toEqual(["mark_through", "mark_unread"]),
  );
  visit.unmount();
  h.read(tall);
  await h.dwell();
  await vi.waitFor(() =>
    expect(sent()).toEqual(["mark_through", "mark_unread", "mark_through"]),
  );
});

it.each([
  { place: "start", top: 40, atEnd: false },
  { place: "end", top: -500, atEnd: true },
])(
  "a tall reply also sent to the channel is read at its $place, past the channel's newest post",
  async ({ top, atEnd }) => {
    const h = await setup((post, viewer) => {
      const root = post("root", 11);
      return [
        root,
        post("tall", 12, [
          ["e", root.id, "", "reply"],
          ["broadcast", "1"],
          ["p", viewer],
        ]),
      ];
    });
    const [root, tall] = h.events as [RelayEvent, RelayEvent];
    h.show(
      [
        [root, top - 100, 100],
        [tall, top, 1000],
      ],
      atEnd,
    );
    h.read(tall, undefined, root);
    await h.dwell();
    expect(h.unread(tall)).toBe(false);
    expect(h.unread(root)).toBe(false);
  },
);

it.each([
  { place: "a channel", dm: false },
  // A DM reads everything through a message, so it waits for the end.
  { place: "a DM", dm: true },
])(
  "in $place's thread, a tall newest reply nested above another leaves the one below unread",
  async ({ dm }) => {
    const h = await setup(
      (post, viewer) => {
        const root = post("root", 11);
        const reply = (content: string, at: number, parent = root) =>
          post(content, at, [
            ["e", root.id, "", "root"],
            ["e", parent.id, "", "reply"],
            ["p", viewer],
          ]);
        const first = reply("first", 12);
        return [root, first, reply("below", 13), reply("tall", 14, first)];
      },
      { dm },
    );
    const [root, first, below, tall] = h.events as [
      RelayEvent,
      RelayEvent,
      RelayEvent,
      RelayEvent,
    ];
    h.show([
      [first, -60, 100],
      [tall, 40, 1000],
      [below, 1040, 100],
    ]);
    h.read(tall, root.id);
    await h.dwell();
    expect(h.unread(tall)).toBe(dm);
    expect(h.unread(below)).toBe(true);
    // Once nothing follows it, as when the branch below folds away, it catches up.
    h.show([
      [first, -60, 100],
      [below, 40, 10],
      [tall, 50, 1000],
    ]);
    await h.dwell();
    expect(h.unread(tall)).toBe(false);
    expect(h.unread(below)).toBe(false);
  },
);
