import { verifiedSymbol } from "nostr-tools";
import { afterEach, expect, it, vi } from "vitest";
import type { ChannelQueries, ChannelSummary } from "./contracts";
import type { RelayEvent } from "./events";
import { createReadState } from "./read-state";
import { readJournal, type ReadJournal } from "./read-state-storage";
import type { ThreadFollowStorage, ThreadFollows } from "./thread-follows";
import { createUnread } from "./unread";

// The incremental Inbox must equal a from-scratch rebuild for every input. A
// second owner over the same read state and roster rebuilds every channel on
// each projection. Events reach both; user actions go through the first, and
// the second follows through the shared read state and follow choices.
const viewer = "a".repeat(64),
  peer = "b".repeat(64),
  other = "c".repeat(64);
const BASE = 1_700_000_000;
let serial = 0;
function event(
  pubkey: string,
  channel: string,
  created_at: number,
  tags: string[][] = [],
  kind = 9,
): RelayEvent {
  return {
    id: (serial++).toString(16).padStart(64, "0"),
    pubkey,
    kind,
    created_at,
    content: `message ${serial}`,
    tags: [["h", channel], ...tags],
    sig: "0".repeat(128),
    [verifiedSymbol]: true,
  };
}
const replyTo = (
  author: string,
  channel: string,
  at: number,
  root: RelayEvent,
  extra: string[][] = [],
) =>
  event(author, channel, at, [
    ["e", root.id, "", "root"],
    ["e", root.id, "", "reply"],
    ...extra,
  ]);
const mention = [["p", viewer]];

const owners: ReturnType<typeof createUnread>[] = [];
afterEach(() => {
  for (const owner of owners.splice(0)) owner.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const initial: readonly ChannelSummary[] = [
  { id: "room", name: "Room", members: [viewer, peer] },
  { id: "side", name: "Side", members: [viewer, peer] },
  { id: "dm", name: "Peer", members: [viewer, peer], channelType: "dm" },
  { id: "solo", name: "Solo", members: [viewer, peer], channelType: "solo" },
];

async function setup() {
  let roster = initial;
  const rosterListeners = new Set<() => void>();
  const channels: ChannelQueries = {
    list: () => ({ status: "ready" as const, channels: roster }),
    subscribeList(listener) {
      rosterListeners.add(listener);
      return () => rosterListeners.delete(listener);
    },
    window() {
      throw new Error("Unread must not inspect windows");
    },
    subscribeWindow() {
      throw new Error("Unread must not subscribe to windows");
    },
    ensureList() {},
    ensure() {},
    loadOlder() {},
  };
  let journal: ReadJournal | undefined;
  let floor = 0;
  const reader = { read: async () => [] as RelayEvent[] };
  const reads = createReadState({
    floor: () => floor,
    viewer,
    reader,
    host: undefined,
    storage: {
      capture: async () => structuredClone(journal),
      async update(change) {
        journal = readJournal(change(journal), viewer);
        return journal;
      },
      close() {},
    },
  });
  await reads.ready;
  let choices: ThreadFollows = new Map();
  const followListeners = [new Set<() => void>(), new Set<() => void>()];
  const follows = (index: number): ThreadFollowStorage => ({
    read: () => choices,
    write(next) {
      choices = new Map(next);
      for (const listener of followListeners[1 - index] ?? []) listener();
    },
    subscribe(listener) {
      followListeners[index]?.add(listener);
      return () => followListeners[index]?.delete(listener);
    },
  });
  const make = (incrementalInbox: boolean) => {
    const owner = createUnread({
      reads,
      channels,
      reader,
      viewer,
      follows: follows(incrementalInbox ? 0 : 1),
      incrementalInbox,
    });
    owners.push(owner);
    return owner;
  };
  const incremental = make(true);
  const rebuilt = make(false);
  const both = [incremental, rebuilt];
  const accept = (...batch: RelayEvent[]) => {
    for (const owner of both) owner.accept(batch);
  };
  const act = async (
    work: (owner: ReturnType<typeof createUnread>) => Promise<unknown>,
  ) => {
    await work(incremental).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const setRoster = (next: readonly ChannelSummary[]) => {
    roster = next;
    for (const listener of [...rosterListeners]) listener();
  };
  const same = () => {
    const actual = incremental.capability.inbox();
    expect(actual).toEqual(rebuilt.capability.inbox());
    return actual;
  };
  const ids = () => incremental.capability.inbox().items.map((item) => item.id);
  return {
    incremental,
    rebuilt,
    accept,
    act,
    setRoster,
    same,
    ids,
    roster: () => roster,
    setFloor(next: number) {
      floor = next;
    },
  };
}
type Harness = Awaited<ReturnType<typeof setup>>;

it("matches a rebuild through new messages, reads, unread marks, removal and membership changes", async () => {
  const h = await setup();
  const clock = vi.spyOn(Date, "now");
  let t = BASE;
  const tick = () => {
    t += 10;
    clock.mockReturnValue(t * 1000);
    return t;
  };
  tick();
  h.same();

  const hello = event(peer, "dm", tick());
  const ping = event(peer, "room", tick(), mention);
  const root = event(other, "room", tick());
  const reply = replyTo(peer, "room", tick(), root);
  const agent = event(peer, "solo", tick());
  h.accept(hello, ping, root, reply, agent);
  expect(h.same().items.length).toBeGreaterThan(2);

  // A new message in one channel, and an irrelevant one that adds no row.
  h.accept(event(peer, "dm", tick()));
  h.same();
  h.accept(event(peer, "side", tick()));
  h.same();

  // The viewer replying joins the thread, so later replies count.
  h.accept(replyTo(viewer, "room", tick(), root));
  h.accept(replyTo(other, "room", tick(), root));
  h.same();

  // Reads: a message, a channel, a Solo timeline.
  await h.act((o) => o.capability.markMessageRead("room", ping.id));
  h.same();
  await h.act((o) => o.capability.markChannelRead("dm"));
  h.same();
  await h.act((o) => o.capability.markTimelineRead("solo", [agent.id]));
  h.same();

  // Mark unread, then clear it.
  await h.act((o) =>
    o.capability.markUnreadLocal({
      kind: "message",
      channelId: "room",
      messageId: ping.id,
    }),
  );
  h.same();
  await h.act((o) =>
    o.capability.markUnreadLocal({ kind: "channel", channelId: "dm" }),
  );
  h.same();
  await h.act((o) =>
    o.capability.clearUnreadLocal({
      kind: "message",
      channelId: "room",
      messageId: ping.id,
    }),
  );
  h.same();

  // A thread follow choice changes which replies count.
  await h.act((o) => o.capability.follow("room", root.id, false));
  h.same();
  await h.act((o) => o.capability.follow("room", root.id, true));
  h.same();

  // A deletion removes a row's evidence.
  h.accept(event(peer, "dm", tick(), [["e", hello.id]], 5));
  h.same();

  // Archive, then remove the viewer from a channel, then restore both.
  const before = h.roster();
  h.setRoster(
    before.map((c) => (c.id === "room" ? { ...c, archived: true } : c)),
  );
  expect(h.ids().some((id) => id.startsWith("room:"))).toBe(false);
  h.same();
  h.setRoster(before);
  expect(h.ids().some((id) => id.startsWith("room:"))).toBe(true);
  h.same();
  h.setRoster(before.filter((c) => c.id !== "dm"));
  h.same();
  h.accept(event(peer, "room", tick(), mention));
  h.same();
  h.setRoster(before);
  h.same();
  h.setRoster(
    before.map((c) => (c.id === "dm" ? { ...c, members: [peer] } : c)),
  );
  h.same();
  h.setRoster(before);
  h.same();
});

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

async function walk(h: Harness, seed: number, steps: number) {
  const next = random(seed);
  const pick = <T>(values: readonly T[]) =>
    values[Math.floor(next() * values.length)] as T;
  const clock = vi.spyOn(Date, "now");
  let t = BASE;
  const tick = () => {
    t += 1 + Math.floor(next() * 20);
    clock.mockReturnValue(t * 1000);
    return t;
  };
  const channelIds = ["room", "side", "dm", "solo"];
  const posted: RelayEvent[] = [];
  const full = h.roster();
  for (let step = 0; step < steps; step++) {
    const channel = pick(channelIds);
    const roots = posted.filter(
      (e) =>
        e.tags[0]?.[1] === channel && !e.tags.some((tag) => tag[0] === "e"),
    );
    const target = posted.length ? pick(posted) : undefined;
    const roll = next();
    if (roll < 0.3) {
      const e = event(
        pick([peer, other]),
        channel,
        tick(),
        next() < 0.3 ? mention : [],
      );
      posted.push(e);
      h.accept(e);
    } else if (roll < 0.42 && roots.length) {
      const e = replyTo(
        pick([peer, other, viewer]),
        channel,
        tick(),
        pick(roots),
        next() < 0.2 ? mention : [],
      );
      posted.push(e);
      h.accept(e);
    } else if (roll < 0.5) {
      const e = event(viewer, channel, tick());
      posted.push(e);
      h.accept(e);
    } else if (roll < 0.56 && target) {
      h.accept(
        event(
          target.pubkey,
          target.tags[0]?.[1] ?? "",
          tick(),
          [["e", target.id]],
          5,
        ),
      );
    } else if (roll < 0.64 && target) {
      const id = target.tags[0]?.[1] ?? "";
      await h.act((o) => o.capability.markMessageRead(id, target.id));
    } else if (roll < 0.7) {
      await h.act((o) => o.capability.markChannelRead(channel));
    } else if (roll < 0.76 && target) {
      const id = target.tags[0]?.[1] ?? "";
      await h.act((o) =>
        o.capability.markUnreadLocal({
          kind: "message",
          channelId: id,
          messageId: target.id,
        }),
      );
    } else if (roll < 0.8) {
      await h.act((o) =>
        o.capability.markUnreadLocal({ kind: "channel", channelId: channel }),
      );
    } else if (roll < 0.84 && target) {
      const id = target.tags[0]?.[1] ?? "";
      await h.act((o) =>
        o.capability.clearUnreadLocal({
          kind: "message",
          channelId: id,
          messageId: target.id,
        }),
      );
    } else if (roll < 0.88 && roots.length) {
      await h.act((o) =>
        o.capability.follow(channel, pick(roots).id, next() < 0.5),
      );
    } else if (roll < 0.91) {
      await h.act((o) =>
        o.capability.markTimelineRead(
          "solo",
          posted
            .filter((e) => e.tags[0]?.[1] === "solo")
            .slice(0, 2)
            .map((e) => e.id),
        ),
      );
    } else if (roll < 0.95) {
      const gone = pick(channelIds);
      h.setRoster(full.filter((c) => c.id !== gone));
    } else if (roll < 0.98) {
      const gone = pick(channelIds);
      h.setRoster(
        full.map((c) => (c.id === gone ? { ...c, archived: true } : c)),
      );
    } else h.setRoster(full);
    h.same();
  }
  return h.same();
}

it.each([1, 2, 3, 4])(
  "matches a rebuild across a random sequence of updates (seed %i)",
  async (seed) => {
    const h = await setup();
    const result = await walk(h, seed, 150);
    expect(result.items.length).toBeGreaterThan(0);
  },
  30_000,
);

it("matches a rebuild as the evidence cap evicts the oldest rows", async () => {
  const h = await setup();
  const clock = vi.spyOn(Date, "now");
  clock.mockReturnValue((BASE + 100_000) * 1000);
  let t = BASE;
  const batch = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      event(
        peer,
        i % 3 === 0 ? "dm" : i % 3 === 1 ? "room" : "side",
        t++,
        i % 5 === 0 ? mention : [],
      ),
    );
  h.accept(...batch(4000));
  h.same();
  for (let round = 0; round < 4; round++) {
    h.accept(...batch(60));
    h.same();
  }
  expect(h.same().items.length).toBeGreaterThan(0);
}, 60_000);

it("keeps the snapshot and untouched rows when nothing they show changed", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const h = await setup();
  h.accept(event(peer, "dm", BASE + 1), event(peer, "room", BASE + 2, mention));
  const listener = vi.fn();
  h.incremental.capability.subscribeInbox(listener);
  const first = h.same();
  const dm = first.items.find((item) => item.channelId === "dm");

  h.accept(event(peer, "side", BASE + 3));
  await vi.advanceTimersByTimeAsync(300);
  expect(h.incremental.capability.inbox()).toBe(first);
  expect(listener).not.toHaveBeenCalled();

  h.accept(event(peer, "room", BASE + 4, mention));
  await vi.advanceTimersByTimeAsync(300);
  const second = h.same();
  expect(listener).toHaveBeenCalledTimes(1);
  expect(second).not.toBe(first);
  expect(second.items.find((item) => item.channelId === "dm")).toBe(dm);
});

it("matches a rebuild when the read retention floor passes cached evidence", async () => {
  const h = await setup();
  h.accept(
    event(peer, "dm", BASE + 1),
    event(peer, "dm", BASE + 2),
    event(peer, "room", BASE + 3, mention),
  );
  expect(h.same().items.find((i) => i.channelId === "dm")).toMatchObject({
    unreadCount: 2,
  });
  h.setFloor(BASE + 1);
  h.accept(event(peer, "side", BASE + 4));
  const { items } = h.same();
  expect(items.find((i) => i.channelId === "dm")).toMatchObject({
    unreadCount: 1,
  });
  h.setFloor(BASE + 5);
  h.accept(event(peer, "side", BASE + 6));
  expect(h.same().items.every((i) => i.unreadCount === 0)).toBe(true);
  h.setFloor(0);
  h.accept(event(peer, "side", BASE + 7));
  h.same();
});
