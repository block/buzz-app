import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "nostr-tools/utils";
import { eventDto } from "./events";
import { createRelaySession } from "./session";
import {
  keypair,
  message,
  metadata,
  roster,
  signed,
  unsigned,
} from "./testing";
import type { RelayEvent, ReadFilter } from "./events";
import type { LiveCallbacks } from "./live";
import { byteSize } from "./budget";
import { createInboxFeed } from "./inbox-feed";

// General #e reads return an empty terminal page. The ordinary #p response is
// still explicitly gated by each test; no incidental timer orders admission.
const owners: ReturnType<typeof createRelaySession>[] = [];
afterEach(() => {
  for (const owner of owners.splice(0)) owner.dispose();
  vi.useRealTimers();
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
function setup(attributed = false) {
  const viewer = keypair(),
    relay = keypair(),
    alice = keypair();
  let live!: LiveCallbacks;
  const calls: {
    filters: readonly ReadFilter[];
    pending: ReturnType<typeof deferred<RelayEvent[]>>;
  }[] = [];
  const query = vi.fn((filters: readonly ReadFilter[]) => {
    if (filters[0]?.["#e"]) return Promise.resolve([] as RelayEvent[]);
    const pending = deferred<RelayEvent[]>();
    calls.push({ filters, pending });
    return pending.promise;
  });
  const owner = createRelaySession({
    viewer: viewer.pubkey,
    relayAuthor: relay.pubkey,
    ...(attributed ? { archiveAuthority: relay.pubkey } : {}),
    query,
    media: () => undefined,
    subscribe(callbacks) {
      live = callbacks;
      return { update() {}, retry() {}, dispose() {} };
    },
  });
  owners.push(owner);
  const admit = (members: string[], at = 10) =>
    live.receive([
      roster(relay, "room", members, at),
      metadata(relay, "room", "Room", at),
    ]);
  return { ...owner, viewer, alice, relay, admit, calls, live, query };
}
async function take(h: ReturnType<typeof setup>, kind: number) {
  await vi.waitFor(() =>
    expect(h.calls.some((call) => call.filters[0]?.kinds?.includes(kind))).toBe(
      true,
    ),
  );
  const index = h.calls.findIndex((call) =>
    call.filters[0]?.kinds?.includes(kind),
  );
  const call = h.calls.splice(index, 1)[0];
  if (!call) throw new Error("Missing expected feed query");
  return call.pending;
}
it("reads addressed history independently of the retained unread window, never a fake complete archive", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const addressed = message(h.alice, "room", "older mention", 20, [
    ["p", h.viewer.pubkey],
  ]);
  const other = message(h.alice, "room", "not addressed", 21);
  const work = h.session.inboxFeed.ensure();
  const mentions = await take(h, 9);
  expect(mentions.promise).toBeDefined();
  mentions.resolve([addressed, other]);
  await work;
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
  // The session reconciles authorized history into shared unread evidence, not a shadow store.
  expect(h.session.unread.inbox().items.map((item) => item.messageId)).toEqual([
    addressed.id,
  ]);
  expect(h.session.channels.window("room").rows).toEqual([]);
  expect(h.query).toHaveBeenCalledTimes(2); // addressed #p and exact #e terminal page
  expect(h.query.mock.calls[1]?.[0]).toEqual([
    {
      kinds: [40003, 5, 9005],
      "#e": [addressed.id],
      limit: 500,
    },
  ]);
  expect(h.query.mock.calls[0]?.[0]).toEqual([
    { kinds: [40002, 9], "#p": [h.viewer.pubkey], limit: 500 },
  ]);
});
it("lists an older mention behind hundreds of newer replies that tag the viewer, with its edit", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const old = addressed(h, "older mention", 20);
  const edit = signed(h.alice, {
    kind: 40003,
    created_at: 21,
    content: "older mention, edited",
    tags: [
      ["h", "room"],
      ["e", old.id],
    ],
  });
  const newer = Array.from({ length: 300 }, (_, i) =>
    addressed(h, `reply ${i}`, 400 - i),
  );
  const targets: number[] = [];
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return [...newer, old].slice(0, filter.limit);
    const ids = filter?.["#e"] ?? [];
    targets.push(ids.length);
    return filter?.kinds?.includes(40003) &&
      ids.includes(old.id) &&
      filter.until === undefined
      ? [edit]
      : [];
  });
  await h.session.inboxFeed.ensure();
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
  expect(rows(h)).toHaveLength(301);
  expect(rows(h).at(-1)).toMatchObject({
    messageId: old.id,
    preview: "older mention, edited",
    mentioned: true,
  });
  expect(Math.max(...targets)).toBeLessThanOrEqual(250);
});
it("shrinks an oversized mention page until it fits, and keeps that size", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const mentions = Array.from({ length: 500 }, (_, i) =>
    addressed(h, `${i} ${"x".repeat(20 * 1024)}`, 1000 - i),
  );
  const limits: (number | undefined)[] = [];
  h.query.mockImplementation(async ([filter]) => {
    if (!filter?.["#p"]) return [];
    limits.push(filter.limit);
    return mentions.slice(0, filter.limit);
  });
  await h.session.inboxFeed.ensure();
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
  expect(rows(h)).toHaveLength(250);
  await h.session.inboxFeed.refresh();
  expect(limits).toEqual([500, 250, 250]);
});
it("waits out slow mention and update reads instead of failing them", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const mention = addressed(h, "mention", 20);
  const slow = (events: RelayEvent[]) =>
    new Promise<RelayEvent[]>((resolve) =>
      setTimeout(() => resolve(events), 20_000),
    );
  h.query.mockImplementation(([filter]) =>
    slow(filter?.["#p"] ? [mention] : []),
  );
  const work = h.session.inboxFeed.ensure();
  await vi.advanceTimersByTimeAsync(40_000);
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
  await work;
});
it.each([
  ["many short edits", 4, 10],
  ["one long edit each", 1, 20 * 1024],
])("settles a full batch of mentions with %s", async (_, each, size) => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const mentions = Array.from({ length: 250 }, (_, i) =>
    addressed(h, `mention ${i}`, 1000 - i),
  );
  const edits = mentions.flatMap((target, i) =>
    Array.from({ length: each }, (_, n) =>
      signed(h.alice, {
        kind: 40003,
        created_at: 9000 - i * each - n,
        content: `edit ${n} ${"e".repeat(size)}`,
        tags: [
          ["h", "room"],
          ["e", target.id],
        ],
      }),
    ),
  );
  // The last mention's newest edit, so its preview falls back to the one before.
  const last = edits.at(-each);
  if (!last) throw Error("Missing fixture edit");
  const deletion = signed(h.alice, {
    kind: 5,
    created_at: 9500,
    content: "",
    tags: [
      ["h", "room"],
      ["e", last.id],
    ],
  });
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return mentions;
    const ids = new Set(filter?.["#e"]);
    const { until = Number.POSITIVE_INFINITY, limit } = filter ?? {};
    return [deletion, ...edits]
      .filter(
        (event) =>
          filter?.kinds?.includes(event.kind) &&
          event.created_at < until &&
          event.tags.some(([name, id]) => name === "e" && id && ids.has(id)),
      )
      .slice(0, limit);
  });
  await h.session.inboxFeed.ensure();
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
  const previews = rows(h).map((item) => item.preview?.slice(0, 6));
  expect(previews).toHaveLength(250);
  expect(previews.filter((text) => text !== "edit 0")).toEqual([
    each === 1 ? "mentio" : "edit 1",
  ]);
});
it("keeps one mention's oversized edits from failing the other groups", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const mentions = Array.from({ length: 500 }, (_, i) =>
    addressed(h, `mention ${i}`, 1000 - i),
  );
  const heavy = mentions[200];
  if (!heavy) throw Error("Missing fixture mention");
  // Four pages of long edits pass the update budget.
  const edits = Array.from({ length: 45 }, (_, n) =>
    signed(h.alice, {
      kind: 40003,
      created_at: 9000 - n,
      content: "e".repeat(100 * 1024),
      tags: [
        ["h", "room"],
        ["e", heavy.id],
      ],
    }),
  );
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return mentions;
    if (!filter?.["#e"]?.includes(heavy.id)) return [];
    const { until = Number.POSITIVE_INFINITY } = filter;
    return edits.filter((edit) => edit.created_at < until).slice(0, 12);
  });
  await h.session.inboxFeed.ensure();
  expect(h.session.inboxFeed.snapshot().status).toBe("error");
  const shown = rows(h).map((row) => row.messageId);
  expect(shown).not.toContain(heavy.id);
  expect(shown.length).toBeGreaterThanOrEqual(450);
});
it("reconciles live addressed updates and drops membership-revoked history before listeners", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const work = h.session.inboxFeed.ensure();
  const mentions = await take(h, 9);
  const first = addressed(h, "first", 20);
  mentions.resolve([first]);
  await work;
  expect(rows(h).map((row) => row.messageId)).toEqual([first.id]);
  const updates: string[][] = [];
  h.session.unread.subscribeInbox(() =>
    updates.push(rows(h).map((row) => row.messageId)),
  );
  const later = addressed(h, "later", 22);
  h.live.receive([later]);
  expect(rows(h).map((row) => row.messageId)).toEqual([later.id, first.id]);
  // Live evidence notifies on the coalescing window, not synchronously.
  expect(updates).toEqual([]);
  await vi.waitFor(() => expect(updates).toEqual([[later.id, first.id]]));
  h.admit([h.alice.pubkey], 30);
  expect(rows(h)).toEqual([]);
  // The revocation notification itself must already expose empty rows.
  expect(updates).toEqual([[later.id, first.id], []]);
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "idle",
  });
});
it("cache clear fences late completions; fresh demand recovers", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey]);
  const old = addressed(h, "old", 20);
  h.live.receive([old]);
  expect(rows(h).map((row) => row.messageId)).toEqual([old.id]);
  const work = h.session.inboxFeed.ensure();
  const mentions = await take(h, 9);
  await h.clearCache();
  expect(rows(h)).toEqual([]);
  mentions.resolve([old]);
  await work;
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "idle",
  });
  expect(rows(h)).toEqual([]);
  expect(h.query).toHaveBeenCalledTimes(1);
  const again = h.session.inboxFeed.ensure();
  (await take(h, 9)).resolve([]);
  await again;
  expect(h.session.inboxFeed.snapshot().status).toBe("ready");
});
it("surfaces read denial without treating it as empty, then retries", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey]);
  const work = h.session.inboxFeed.ensure();
  (await take(h, 9)).reject(new Error("restricted: feed unavailable"));
  await work;
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "error",
    error: "restricted: feed unavailable",
  });
  const again = h.session.inboxFeed.refresh();
  (await take(h, 9)).resolve([]);
  await again;
  expect(h.session.inboxFeed.snapshot().status).toBe("ready");
});

async function discover(h: ReturnType<typeof setup>) {
  h.session.channels.ensureList();
  (await take(h, 39002)).resolve([
    roster(h.relay, "room", [h.viewer.pubkey, h.alice.pubkey], 10),
    metadata(h.relay, "room", "Room", 10),
  ]);
  await vi.waitFor(() =>
    expect(h.session.channels.list().status).toBe("ready"),
  );
}
const rows = (h: ReturnType<typeof setup>) => h.session.unread.inbox().items;
const addressed = (h: ReturnType<typeof setup>, text: string, at: number) =>
  message(h.alice, "room", text, at, [["p", h.viewer.pubkey]]);
it("complete initial roster remains lazy; first demand, invalidation and fresh demand really read", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const h = setup();
  await discover(h);
  expect(
    h.query.mock.calls.some(([filters]) =>
      filters.some((filter) => !!filter["#p"] && filter.kinds?.includes(9)),
    ),
  ).toBe(false);
  expect(h.session.inboxFeed.snapshot().status).toBe("idle");
  const first = h.session.inboxFeed.ensure();
  const gate = await take(h, 9);
  expect(h.session.inboxFeed.snapshot().status).toBe("loading");
  const issue = addressed(h, "historical mention", 15);
  gate.resolve([issue]);
  await first;
  expect(rows(h).map((row) => row.preview)).toContain("historical mention");
  const addressedReads = () =>
    h.query.mock.calls.filter(([filters]) =>
      filters.some((filter) => !!filter["#p"] && filter.kinds?.includes(9)),
    ).length;
  const count = addressedReads();
  expect(count).toBe(1);
  h.admit([h.alice.pubkey], 30);
  expect(rows(h)).toEqual([]);
  // Admission/listeners run synchronously; drain microtasks and the existing
  // zero-delay scheduling boundary before granting any fresh Inbox demand.
  await vi.advanceTimersByTimeAsync(0);
  expect(addressedReads()).toBe(count);
  expect(h.session.inboxFeed.snapshot().status).toBe("idle");
  const next = h.session.inboxFeed.ensure();
  const fresh = await take(h, 9);
  expect(addressedReads()).toBe(count + 1);
  fresh.resolve([issue]);
  await next;
  expect(h.session.inboxFeed.snapshot().status).toBe("ready");
  expect(rows(h)).toEqual([]);
});
it("reconnect recovers demanded feed but never starts an unopened feed", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const h = setup();
  await discover(h);
  h.live.state({ status: "connected", routes: [] });
  h.live.state({ status: "retrying", routes: [] });
  h.live.state({ status: "connected", routes: [] });
  h.live.established();
  await vi.advanceTimersByTimeAsync(0);
  // Complete the roster and the existing zero-delay reconnect callback explicitly.
  (await take(h, 39002)).resolve([
    roster(h.relay, "room", [h.viewer.pubkey, h.alice.pubkey], 10),
    metadata(h.relay, "room", "Room", 10),
  ]);
  await vi.waitFor(() =>
    expect(h.session.channels.list().status).toBe("ready"),
  );
  expect(h.session.inboxFeed.snapshot().status).toBe("idle");
  const first = h.session.inboxFeed.ensure();
  (await take(h, 9)).resolve([]);
  await first;
  h.live.state({ status: "retrying", routes: [] });
  expect(h.session.inboxFeed.snapshot().status).toBe("idle");
  h.live.state({ status: "connected", routes: [] });
  h.live.established();
  await vi.advanceTimersByTimeAsync(0);
  (await take(h, 39002)).resolve([
    roster(h.relay, "room", [h.viewer.pubkey, h.alice.pubkey], 10),
    metadata(h.relay, "room", "Room", 10),
  ]);
  (await take(h, 9)).resolve([addressed(h, "reconnected mention", 30)]);
  await vi.waitFor(() =>
    expect(h.session.inboxFeed.snapshot().status).toBe("ready"),
  );
  expect(rows(h).map((row) => row.preview)).toContain("reconnected mention");
});
it("finite completion merges concurrent live chat arrivals and author deletions", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const old = addressed(h, "old", 20),
    live = addressed(h, "live", 30);
  // Establish deletion admission before holding the finite mention read.
  h.live.receive([old]);
  const first = h.session.inboxFeed.ensure();
  const mention = await take(h, 9);
  try {
    h.live.receive([live]);
    expect(rows(h).map((row) => row.preview)).toContain("live");
    h.live.receive([
      signed(h.alice, {
        kind: 5,
        tags: [["e", old.id]],
        content: "",
        created_at: 31,
      }),
    ]);
  } finally {
    mention.resolve([old]);
  }
  await first;
  expect(rows(h).map((row) => row.preview)).toEqual(["live"]);
  const again = h.session.inboxFeed.refresh();
  const stale = await take(h, 9);
  h.admit([h.alice.pubkey], 40);
  stale.resolve([old, live]);
  await again;
  expect(rows(h)).toEqual([]);
});
it("71 admitted author deletions keep shared rows deleted without aborting a held finite attempt", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const chats = Array.from({ length: 71 }, (_, i) =>
    addressed(h, `delete ${i}`, 20 + i),
  );
  // Establish every target's actual row and shared reference admission first.
  h.live.receive(chats);
  expect(
    rows(h)
      .map((row) => row.messageId)
      .sort(),
  ).toEqual(chats.map((chat) => chat.id).sort());
  const feed = h.session.inboxFeed;
  const work = feed.ensure();
  const held = await take(h, 9);
  const deletions = chats.map((chat, i) =>
    signed(h.alice, {
      kind: i % 2 ? 9005 : 5,
      tags: [["e", chat.id]],
      content: "",
      created_at: 100 + i,
    }),
  );
  expect(new Set(deletions.map((event) => event.id)).size).toBe(71);
  try {
    h.live.receive(deletions);
    expect(rows(h)).toEqual([]);
    // The retired guard failed here on deletion 71 despite remaining well
    // inside shared unread and finite auxiliary budgets.
    expect(feed.snapshot().status).toBe("loading");
  } finally {
    held.resolve(chats.slice(0, 50));
    await work;
  }
  expect(feed.snapshot()).toMatchObject({
    status: "ready",
    error: undefined,
  });
  expect(rows(h)).toEqual([]); // Late addressed history cannot resurrect them.
  expect(h.query).toHaveBeenCalledTimes(2);
  expect(h.query.mock.calls[1]?.[0]).toEqual([
    {
      kinds: [40003, 5, 9005],
      "#e": chats
        .slice(0, 50)
        .map((chat) => chat.id)
        .sort(),
      limit: 500,
    },
  ]);
});
it("channel feed history uses the shared fold: own/deleted rows stay absent and unresolved roots never duplicate", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const root = message(h.viewer, "room", "root", 15);
  const reply = message(h.alice, "room", "reply", 20, [
    ["p", h.viewer.pubkey],
    ["e", root.id, "", "reply"],
  ]);
  const own = message(h.viewer, "room", "own addressed", 21, [
    ["p", h.viewer.pubkey],
  ]);
  const work = h.session.inboxFeed.ensure();
  (await take(h, 9)).resolve([reply, own]);
  await work;
  expect(rows(h).map((row) => row.id)).toEqual([`room:${reply.id}`]);
  h.live.receive([root]);
  expect(rows(h).map((row) => row.id)).toEqual([`room:${root.id}`]);
  h.live.receive([
    signed(h.alice, {
      kind: 5,
      tags: [
        ["h", "room"],
        ["e", reply.id],
      ],
      content: "",
      created_at: 30,
    }),
  ]);
  expect(rows(h)).toEqual([]);
  const refresh = h.session.inboxFeed.refresh();
  (await take(h, 9)).resolve([reply, own]);
  await refresh;
  expect(rows(h)).toEqual([]);
});

it("a live deletion arriving before a held finite result suppresses its late row even while loading", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const chat = addressed(h, "late deleted", 20);
  // Establish shared target visibility first; orphan reference-only deletions
  // are deliberately not admitted by the session access owner.
  h.live.receive([chat]);
  const work = h.session.inboxFeed.ensure();
  const mention = await take(h, 9);
  h.live.receive([
    signed(h.alice, {
      kind: 5,
      tags: [["e", chat.id]],
      content: "",
      created_at: 30,
    }),
  ]);
  mention.resolve([chat]);
  await work;
  expect(rows(h)).toEqual([]);
});

it.each([false, true])(
  "disposal erases populated unread rows and feed metadata and rejects late completion (pending=%s)",
  async (pending) => {
    const h = setup();
    h.admit([h.viewer.pubkey, h.alice.pubkey]);
    const feed = h.session.inboxFeed;
    const unread = h.session.unread;
    const mention = addressed(h, "retired mention", 20);
    const initial = feed.ensure();
    (await take(h, 9)).resolve([mention]);
    await initial;
    expect(feed.snapshot()).toMatchObject({
      status: "ready",
    });
    expect(unread.inbox().items.map((row) => row.messageId)).toEqual([
      mention.id,
    ]);
    const work = pending ? feed.refresh() : undefined;
    const held = pending ? await take(h, 9) : undefined;
    const notify = vi.fn();
    const notifyRows = vi.fn();
    feed.subscribe(notify);
    unread.subscribeInbox(notifyRows);
    try {
      h.dispose();
      expect(feed.snapshot()).toMatchObject({
        status: "idle",
      });
      expect(unread.inbox().items).toEqual([]);
      expect(notify).not.toHaveBeenCalled();
      expect(notifyRows).not.toHaveBeenCalled();
    } finally {
      held?.resolve([mention]);
      await work;
    }
    expect(feed.snapshot()).toMatchObject({
      status: "idle",
    });
    expect(unread.inbox().items).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
    expect(notifyRows).not.toHaveBeenCalled();
  },
);

it("joining after public pre-membership history needs fresh shared admission, not another feed read", async () => {
  const h = setup();
  h.live.receive([
    roster(h.relay, "room", [h.alice.pubkey], 10),
    metadata(h.relay, "room", "Room", 10, [["public"]]),
  ]);
  const chat = addressed(h, "Addressed chat", 20);
  const work = h.session.inboxFeed.ensure();
  (await take(h, 9)).resolve([chat]);
  await work;
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
  expect(rows(h)).toEqual([]);
  const reads = h.query.mock.calls.length;
  expect(reads).toBe(1);
  expect(h.query.mock.calls.some(([filters]) => filters[0]?.["#e"])).toBe(
    false,
  );
  h.admit([h.viewer.pubkey, h.alice.pubkey], 30);
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
  // Unread never admitted the pre-membership chat. Joining alone cannot create
  // a row or completeness obligation from that unretained evidence.
  expect(rows(h)).toEqual([]);
  await h.session.inboxFeed.ensure();
  expect(h.query).toHaveBeenCalledTimes(reads);
  h.live.receive([chat]);
  expect(rows(h).map((row) => row.messageId)).toEqual([chat.id]);
});
it("excludes nonchat and approvals from unread rows and completeness targets and coalesces one bounded chat request", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const chat = addressed(h, "Chat mention", 20);
  const nonchat = [
    1, 45001, 45003, 1618, 1619, 1621, 1630, 1631, 1632, 1633, 46010, 46011,
    46012,
  ].map((kind) =>
    signed(h.alice, {
      kind,
      content: `Excluded ${kind}`,
      created_at: 21,
      tags: [
        ["h", "room"],
        ["p", h.viewer.pubkey],
        ["a", `30617:${h.alice.pubkey}:repo`],
      ],
    }),
  );
  const first = h.session.inboxFeed.ensure(),
    second = h.session.inboxFeed.refresh();
  (await take(h, 9)).resolve([chat, ...nonchat]);
  await Promise.all([first, second]);
  expect(h.query).toHaveBeenCalledTimes(2); // one coalesced #p, one #e closure
  expect(h.query.mock.calls[1]?.[0]).toEqual([
    { kinds: [40003, 5, 9005], "#e": [chat.id], limit: 500 },
  ]);
  expect(rows(h).map((row) => row.messageId)).toEqual([chat.id]);
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
  const before = h.session.unread.inbox();
  h.live.receive(nonchat);
  expect(h.session.unread.inbox()).toBe(before);
  expect(rows(h).map((row) => row.messageId)).toEqual([chat.id]);
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
});

it("settles a signed old addressed edit after 500 newer ordinary rows without opening detail or live replay", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const old = addressed(h, "OLD BODY", 20);
  const edit = signed(h.alice, {
    kind: 40003,
    created_at: 21,
    content: "CURRENT BODY",
    tags: [
      ["h", "room"],
      ["e", old.id],
    ],
  });
  const newer = Array.from({ length: 500 }, (_, i) =>
    message(h.alice, "room", `ordinary ${i}`, 100 + i),
  );
  const addressedQuery = deferred<RelayEvent[]>();
  const filters: ReadFilter[] = [];
  h.query.mockImplementation(async ([filter]) => {
    if (!filter) return [];
    filters.push(filter);
    if (filter["#p"]) return addressedQuery.promise;
    if (filter["#h"]) return newer;
    if (filter["#e"]?.includes(old.id)) {
      // General #e, not include_aux on #p, returns author edits of exact IDs.
      return filter.until === undefined ? [edit] : [];
    }
    if (filter["#e"]?.includes(edit.id)) return [];
    return [];
  });
  const unread = h.session.unread.ensure();
  await unread;
  expect(rows(h)).toEqual([]);
  const work = h.session.inboxFeed.ensure();
  await vi.waitFor(() =>
    expect(filters.some((filter) => !!filter["#p"])).toBe(true),
  );
  addressedQuery.resolve([old]);
  await work;
  expect(rows(h).map((item) => item.preview)).toEqual(["CURRENT BODY"]);
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
  // The unread repair's own edit read asks for no deletions.
  expect(
    filters.filter((filter) => filter["#e"] && filter.kinds?.includes(5)),
  ).toEqual([
    { kinds: [40003, 5, 9005], "#e": [old.id], limit: 500 },
    {
      kinds: [40003, 5, 9005],
      "#e": [old.id],
      limit: 500,
      until: 21,
      before_id: edit.id,
    },
    { kinds: [5, 9005], "#e": [edit.id], limit: 500 },
  ]);
  expect(filters.find((filter) => filter["#p"])).toEqual({
    kinds: [40002, 9],
    "#p": [h.viewer.pubkey],
    limit: 500,
  });
  expect(h.session.channels.window("room").rows).toEqual([]);
});

it("keeps a shown preview through held and failed refreshes until the settled one replaces it", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const old = addressed(h, "OLD BODY", 20);
  const edit = signed(h.alice, {
    kind: 40003,
    created_at: 21,
    content: "CURRENT BODY",
    tags: [
      ["h", "room"],
      ["e", old.id],
    ],
  });
  let edited = false;
  let tombstones = deferred<RelayEvent[]>();
  const tombstoneReads = vi.fn();
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return [old];
    if (filter?.until !== undefined) return [];
    if (filter?.["#e"]?.includes(old.id)) return edited ? [edit] : [];
    if (filter?.["#e"]?.includes(edit.id)) {
      tombstoneReads();
      return tombstones.promise;
    }
    return [];
  });
  const feed = h.session.inboxFeed;
  await feed.ensure();
  const shown = [rows(h)[0]?.preview];
  const observe = () => {
    const preview = rows(h)[0]?.preview;
    if (preview !== shown.at(-1)) shown.push(preview);
  };
  const stops = [
    h.session.unread.subscribeInbox(observe),
    feed.subscribe(observe),
  ];
  try {
    edited = true;
    const failing = feed.refresh();
    await vi.waitFor(() => expect(tombstoneReads).toHaveBeenCalledTimes(1));
    observe();
    tombstones.reject(new Error("edit tombstones unavailable"));
    await failing;
    observe();
    expect(feed.snapshot()).toMatchObject({
      status: "error",
      error: "edit tombstones unavailable",
    });
    expect(shown).toEqual(["OLD BODY"]);
    tombstones = deferred();
    const retry = feed.refresh();
    await vi.waitFor(() => expect(tombstoneReads).toHaveBeenCalledTimes(2));
    observe();
    expect(shown).toEqual(["OLD BODY"]);
    tombstones.resolve([]);
    await retry;
    observe();
    expect(shown).toEqual(["OLD BODY", "CURRENT BODY"]);
    expect(feed.snapshot().status).toBe("ready");
  } finally {
    tombstones.resolve([]);
    for (const stop of stops) stop();
  }
});

it("a mention without a channel neither shows nor holds up the others", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const mention = addressed(h, "mention", 20);
  const homeless = signed(h.alice, {
    kind: 9,
    created_at: 21,
    content: "no channel",
    tags: [["p", h.viewer.pubkey]],
  });
  const edit = signed(h.alice, {
    kind: 40003,
    created_at: 22,
    content: "no channel, edited",
    tags: [["e", homeless.id]],
  });
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return [homeless, mention];
    return filter?.["#e"]?.includes(homeless.id) && filter.until === undefined
      ? [edit]
      : [];
  });
  await h.session.inboxFeed.ensure();
  expect(h.session.inboxFeed.snapshot().status).toBe("ready");
  expect(rows(h).map((row) => row.preview)).toEqual(["mention"]);
});

it.each(["stored", "live"] as const)(
  "applies a %s deletion that names mentions read in different groups",
  async (source) => {
    const h = setup();
    h.admit([h.viewer.pubkey, h.alice.pubkey]);
    const mentions = Array.from({ length: 300 }, (_, i) =>
      unsigned(h.alice, {
        kind: 9,
        content: `mention ${i}`,
        created_at: 1000 - i,
        tags: [
          ["h", "room"],
          ["p", h.viewer.pubkey],
        ],
      }),
    );
    const removed = [mentions[0]?.id ?? "", mentions[299]?.id ?? ""];
    const deletion = unsigned(h.alice, {
      kind: 5,
      content: "",
      created_at: 2000,
      tags: [["h", "room"], ...removed.map((id) => ["e", id])],
    });
    let groups = 0;
    h.query.mockImplementation(async ([filter]) => {
      if (filter?.["#p"]) return mentions;
      if (!filter?.["#e"] || filter.until !== undefined) return [];
      groups++;
      if (source === "stored")
        return removed.some((id) => filter["#e"]?.includes(id))
          ? [deletion]
          : [];
      // The first group's updates are already read.
      if (groups === 2) h.live.receive([deletion]);
      return [];
    });
    await h.session.inboxFeed.ensure();
    expect(groups).toBe(2);
    expect(h.session.inboxFeed.snapshot().status).toBe("ready");
    expect(rows(h).map((row) => row.preview)).toEqual(
      mentions.slice(1, -1).map((mention) => mention.content),
    );
  },
);

it.each(["stored", "live"] as const)(
  "a %s deletion that cannot be verified holds back only the mention it names",
  async (source) => {
    const h = setup();
    h.admit([h.viewer.pubkey, h.alice.pubkey]);
    const mentions = Array.from({ length: 200 }, (_, i) =>
      unsigned(h.alice, {
        kind: 9,
        content: `mention ${i}`,
        created_at: 1000 - i,
        tags: [
          ["h", "room"],
          ["p", h.viewer.pubkey],
        ],
      }),
    );
    const named = mentions[70]?.id ?? "";
    const deletion = unsigned(h.alice, {
      kind: 5,
      content: "",
      created_at: 2000,
      tags: [
        ["h", "room"],
        ["e", named],
        ["e", message(h.alice, "room", "never loaded", 5).id],
      ],
    });
    let stored = source === "stored";
    h.query.mockImplementation(async ([filter]) => {
      if (filter?.["#p"]) return mentions;
      if (!filter?.["#e"]?.includes(named) || filter.until !== undefined)
        return [];
      if (stored) return [deletion];
      // Published after this read; later ones return it.
      stored = true;
      h.live.receive([deletion]);
      return [];
    });
    const others = mentions
      .filter(({ id }) => id !== named)
      .map(({ content }) => content);
    const feed = h.session.inboxFeed;
    for (const read of [feed.ensure, feed.refresh]) {
      await read();
      expect(feed.snapshot()).toMatchObject({
        status: "error",
        error:
          "Inbox message updates could not be verified for current access. Retry inbox.",
        transient: undefined,
      });
      expect(rows(h).map((row) => row.preview)).toEqual(others);
    }
  },
);

it("keeps the newest mentions when unread evidence has no room for them all", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const event = (
    kind: number,
    content: string,
    created_at: number,
    tag: string[],
  ) =>
    unsigned(h.alice, {
      kind,
      content,
      created_at,
      tags: [["h", "room"], tag],
    });
  // Newer ordinary messages fill the window.
  h.live.receive(
    Array.from({ length: 4000 }, (_, i) =>
      event(9, `ordinary ${i}`, 5000 + i, ["t", "ordinary"]),
    ),
  );
  const mentions = Array.from({ length: 500 }, (_, i) =>
    event(9, `mention ${i}`, 3000 - i, ["p", h.viewer.pubkey]),
  );
  const edits = mentions.flatMap((mention, i) =>
    [1, 0].map((n) =>
      event(40003, `edit ${n} of ${i}`, 20_000 - 2 * i + n, ["e", mention.id]),
    ),
  );
  // Ties the oldest mentions to a newer one, not the whole page together.
  const removed = [499, 498, 100].map((i) => mentions[i]?.id ?? "");
  const deletion = unsigned(h.alice, {
    kind: 5,
    content: "",
    created_at: 30_000,
    tags: [["h", "room"], ...removed.map((id) => ["e", id])],
  });
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return mentions;
    const ids = new Set(filter?.["#e"]);
    const { until = Number.POSITIVE_INFINITY, limit } = filter ?? {};
    return [deletion, ...edits]
      .filter(
        (update) =>
          filter?.kinds?.includes(update.kind) &&
          update.created_at < until &&
          update.tags.some(([, id]) => id && ids.has(id)),
      )
      .slice(0, limit);
  });
  await h.session.inboxFeed.ensure();
  expect(
    rows(h)
      .slice(0, 250)
      .map((row) => row.preview),
  ).toEqual(
    Array.from({ length: 248 }, (_, i) => `edit 1 of ${i}`).filter(
      (_, i) => i !== 100,
    ),
  );
});

it("applies edits and deletions that arrive live while their mentions' stored updates are read", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const edited = addressed(h, "OLD BODY", 20);
  const removed = addressed(h, "REMOVED BODY", 21);
  const restored = addressed(h, "restored", 22);
  const update = (kind: number, target: string, at: number, content = "") =>
    signed(h.alice, {
      kind,
      created_at: at,
      content,
      tags: [
        ["h", "room"],
        ["e", target],
      ],
    });
  const undone = update(40003, restored.id, 32, "UNDONE EDIT");
  const held = deferred<RelayEvent[]>();
  let reads = 0;
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return [edited, removed, restored];
    if (!filter?.["#e"]) return [];
    reads++;
    return held.promise;
  });
  const shown = new Set<string>();
  const stop = h.session.unread.subscribeInbox(() => {
    for (const row of rows(h)) shown.add(row.preview);
  });
  const work = h.session.inboxFeed.ensure();
  try {
    await vi.waitFor(() => expect(reads).toBe(1));
    h.live.receive([update(40003, edited.id, 30, "CURRENT BODY")]);
    h.live.receive([update(5, removed.id, 31)]);
    // One batch, newest first: the deletion comes before the edit it removes.
    h.live.receive([update(5, undone.id, 33), undone]);
    expect(rows(h)).toEqual([]);
    held.resolve([]);
    await work;
    expect(h.session.inboxFeed.snapshot().status).toBe("ready");
    expect(rows(h).map((row) => row.preview)).toEqual([
      "restored",
      "CURRENT BODY",
    ]);
    await vi.waitFor(() =>
      expect([...shown].sort()).toEqual(["CURRENT BODY", "restored"]),
    );
  } finally {
    stop();
    held.resolve([]);
  }
});

it("shows a mention whose stored edit was deleted only once that deletion is read", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const target = addressed(h, "original", 20);
  const edit = signed(h.alice, {
    kind: 40003,
    created_at: 21,
    content: "superseded",
    tags: [
      ["h", "room"],
      ["e", target.id],
    ],
  });
  const deletion = signed(h.alice, {
    kind: 5,
    created_at: 22,
    content: "",
    tags: [["e", edit.id]],
  });
  let release!: (events: RelayEvent[]) => void;
  const held = new Promise<RelayEvent[]>((resolve) => {
    release = resolve;
  });
  const tombstoneReads = vi.fn();
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return [target];
    if (filter?.["#e"]?.includes(target.id))
      return filter.until === undefined ? [edit] : [];
    if (filter?.["#e"]?.includes(edit.id)) {
      tombstoneReads();
      return filter.until === undefined ? held : [];
    }
    return [];
  });
  const shown: string[] = [];
  const stop = h.session.unread.subscribeInbox(() => {
    shown.push(...rows(h).map((row) => row.preview));
  });
  const work = h.session.inboxFeed.ensure();
  try {
    await vi.waitFor(() => expect(tombstoneReads).toHaveBeenCalled());
    expect(rows(h)).toEqual([]);
    release([deletion]);
    await work;
    expect(rows(h)[0]?.preview).toBe("original");
    expect(h.session.inboxFeed.snapshot().status).toBe("ready");
    expect(shown).not.toContain("superseded");
  } finally {
    stop();
    release([]);
  }
});

it("a synchronous loading subscriber clears demand without stranding a stale work promise", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  let once = true;
  const feed = h.session.inboxFeed;
  const stop = feed.subscribe(() => {
    if (once && feed.snapshot().status === "loading") {
      once = false;
      feed.clear();
    }
  });
  try {
    const cancelled = feed.ensure();
    // Explicitly settle the fixture's aborted request, without a test timeout.
    (await take(h, 9)).resolve([]);
    await cancelled;
    expect(feed.snapshot()).toMatchObject({ status: "idle" });
    const fresh = feed.ensure();
    (await take(h, 9)).resolve([]);
    await fresh;
    expect(feed.snapshot().status).toBe("ready");
  } finally {
    stop();
  }
});

it("a non-advancing edit page fails and admits nothing", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const target = addressed(h, "original", 20);
  const edits = Array.from({ length: 2 }, (_, i) =>
    signed(h.alice, {
      kind: 40003,
      created_at: 30 + i,
      content: `revision ${i}`,
      tags: [
        ["h", "room"],
        ["e", target.id],
      ],
    }),
  );
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return [target];
    if (filter?.["#e"]?.includes(target.id)) return edits;
    return [];
  });
  await h.session.inboxFeed.ensure();
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "error",
    error: "Inbox message updates did not advance. Retry inbox.",
  });
  expect(rows(h)).toEqual([]);
});

it("ordinary live receive after cache clearing does not throw from the finite callback fence", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  await h.clearCache();
  expect(() => h.live.receive([addressed(h, "ordinary", 20)])).not.toThrow();
});

it.each([
  ["author", false],
  ["owner", false],
  ["actor", false],
  ["p", false],
  ["owner", true],
  ["actor", true],
  ["p", true],
] as const)(
  "refresh checks a retained %s edit omitted after disconnect (ownership pending=%s)",
  async (authority, pendingOwnership) => {
    const attributed = authority === "actor" || authority === "p";
    const h = setup(attributed);
    h.admit([h.viewer.pubkey, h.alice.pubkey]);
    h.live.state({ status: "connected", routes: [] });
    const target = attributed
      ? signed(h.relay, {
          kind: 9,
          created_at: 20,
          content: "original",
          tags: [
            [authority, h.alice.pubkey],
            ["h", "room"],
            ["p", h.viewer.pubkey],
          ],
        })
      : addressed(h, "original", 20);
    const editor = authority === "author" ? h.alice : h.viewer;
    const profile = (at: number) =>
      eventDto(
        signed(h.alice, {
          kind: 0,
          created_at: at,
          content: "{}",
          tags: [
            [
              "auth",
              h.viewer.pubkey,
              "",
              bytesToHex(
                schnorr.sign(
                  createHash("sha256")
                    .update(`nostr:agent-auth:${h.alice.pubkey}:`)
                    .digest(),
                  h.viewer.secret,
                ),
              ),
            ],
          ],
        }),
      );
    if (authority !== "author") {
      h.live.receive([profile(10)]);
      await vi.waitFor(() =>
        expect(h.session.profiles.owner?.(h.alice.pubkey)).toBe(
          h.viewer.pubkey,
        ),
      );
    }
    const edit = signed(editor, {
      kind: 40003,
      created_at: 21,
      content: "deleted edit",
      tags: [
        ["h", "room"],
        ["e", target.id],
      ],
    });
    const deletion = signed(editor, {
      kind: 9005,
      created_at: 22,
      content: "",
      tags: [["e", edit.id]],
    });
    const held = deferred<RelayEvent[]>();
    let attempt = 0;
    let tombstoneReads = 0;
    h.query.mockImplementation(async ([filter]) => {
      if (filter?.["#p"]) {
        attempt++;
        return [target];
      }
      if (filter?.until !== undefined) return [];
      if (filter?.["#e"]?.includes(target.id))
        return attempt === 1 ? [edit] : [];
      if (filter?.["#e"]?.includes(edit.id)) {
        tombstoneReads++;
        return attempt === 1 ? [] : held.promise;
      }
      return [];
    });
    const feed = h.session.inboxFeed;
    await feed.ensure();
    expect(feed.snapshot()).toMatchObject({ status: "ready" });
    expect(rows(h)[0]?.preview).toBe("deleted edit");
    const verification = deferred<ArrayBuffer>();
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`nostr:agent-auth:${h.alice.pubkey}:`),
    );
    const heldDigest = pendingOwnership
      ? vi
          .spyOn(crypto.subtle, "digest")
          .mockImplementationOnce(() => verification.promise)
      : undefined;
    try {
      if (pendingOwnership) {
        h.live.receive([profile(23)]);
        expect(h.session.profiles.owner?.(h.alice.pubkey)).toBeUndefined();
      }
      h.live.state({ status: "retrying", routes: [] });
      h.live.state({ status: "connected", routes: [] });
      const next = feed.refresh();
      await vi.waitFor(() => expect(tombstoneReads).toBe(2));
      expect(feed.snapshot().status).toBe("loading");
      // An edit by the owner counts only while their ownership is verified.
      expect(rows(h)[0]?.preview).toBe(
        pendingOwnership ? "original" : "deleted edit",
      );
      held.resolve([deletion]);
      await next;
      verification.resolve(digest);
      if (pendingOwnership)
        await vi.waitFor(() =>
          expect(h.session.profiles.owner?.(h.alice.pubkey)).toBe(
            h.viewer.pubkey,
          ),
        );
      expect(rows(h)[0]?.preview).toBe("original");
      expect(feed.snapshot()).toMatchObject({
        status: "ready",
      });
    } finally {
      held.resolve([]);
      verification.resolve(digest);
      heldDigest?.mockRestore();
    }
  },
);

it("a mention with an update this session cannot verify is not shown", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const target = addressed(h, "original", 20);
  const unretained = message(h.alice, "room", "another removal target", 21);
  const deletion = signed(h.alice, {
    kind: 5,
    created_at: 30,
    content: "",
    tags: [
      ["h", "room"],
      ["e", target.id],
      ["e", unretained.id],
    ],
  });
  const olderEdit = signed(h.alice, {
    kind: 40003,
    created_at: 25,
    content: "older applicable update",
    tags: [
      ["h", "room"],
      ["e", target.id],
    ],
  });
  const mentions = deferred<RelayEvent[]>();
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return mentions.promise;
    if (filter?.["#e"]?.includes(target.id)) {
      if (filter.until === undefined) return [deletion];
      return filter.until === 30 ? [olderEdit] : [];
    }
    return [];
  });
  const feed = h.session.inboxFeed;
  const work = feed.ensure();
  try {
    await vi.waitFor(() => expect(h.query).toHaveBeenCalledTimes(1));
    expect(rows(h)).toEqual([]);
    mentions.resolve([target]);
    await work;
    // Fail closed rather than show a body the withheld deletion may remove.
    expect(feed.snapshot()).toMatchObject({
      status: "error",
      error:
        "Inbox message updates could not be verified for current access. Retry inbox.",
    });
    expect(rows(h)).toEqual([]);
    // Existing shared admission can later supply the missing reference.
    h.live.receive([unretained]);
    await feed.refresh();
    expect(feed.snapshot()).toMatchObject({ status: "ready" });
    expect(rows(h)).toEqual([]); // Author's bulk deletion is now fully admitted.
  } finally {
    mentions.resolve([]);
  }
});

it("a signed short-page walk settles edits and checks their deletion dependencies", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const target = addressed(h, "original", 20);
  const edits = Array.from({ length: 3 }, (_, i) =>
    signed(h.alice, {
      kind: 40003,
      created_at: 33 - i,
      content: `revision ${i}`,
      tags: [
        ["h", "room"],
        ["e", target.id],
      ],
    }),
  );
  const pages: ReadFilter[] = [];
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return [target];
    if (filter?.["#e"]?.includes(target.id)) {
      pages.push(filter);
      return edits
        .filter(
          (edit) =>
            filter.until === undefined || edit.created_at < filter.until,
        )
        .slice(0, 1);
    }
    return [];
  });
  await h.session.inboxFeed.ensure();
  expect(pages.map((filter) => filter.until)).toEqual([undefined, 33, 32, 31]);
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
  expect(rows(h)[0]?.preview).toBe("revision 0");
  expect(
    h.query.mock.calls.some(
      ([filters]) =>
        filters[0]?.kinds?.join(",") === "5,9005" &&
        filters[0]?.["#e"]?.length === 3,
    ),
  ).toBe(true);
});

// Retention budgets belong to the feed, not signing/session folding. Synthetic
// DTOs model the already-verified reader boundary here; signed admission, edits,
// and short-page closure remain covered through the real session above.
it.each(["events", "bytes"] as const)(
  "walks advancing auxiliary pages with a discriminating %s budget outcome",
  async (budget) => {
    const h = setup();
    h.admit([h.viewer.pubkey, h.alice.pubkey]);
    const target = addressed(h, "original", 20);
    const count = budget === "events" ? 2001 : 9;
    const edits: RelayEvent[] = Array.from({ length: count }, (_, i) => ({
      ...target,
      id: (i + 1).toString(16).padStart(64, "0"),
      kind: 40003,
      created_at: 30 + count - i,
      content: budget === "bytes" ? "x".repeat(512 * 1024) : `revision ${i}`,
      tags: [
        ["h", "room"],
        ["e", target.id],
      ],
    }));
    expect(edits.length > 2000).toBe(budget === "events");
    expect(byteSize(edits) > 4 * 1024 * 1024).toBe(budget === "bytes");
    const pageSize = budget === "events" ? 500 : 3;
    const pages: ReadFilter[] = [];
    const admitted: string[] = [];
    const reader = {
      read: vi.fn(async (filters: readonly ReadFilter[]) => {
        const filter = filters[0];
        if (filter?.["#p"]) return [target];
        if (!filter?.["#e"]?.includes(target.id)) return [];
        pages.push(filter);
        return edits
          .filter(
            (edit) =>
              filter.until === undefined || edit.created_at < filter.until,
          )
          .slice(0, pageSize);
      }),
    };
    const feed = createInboxFeed({
      viewer: h.viewer.pubkey,
      channels: h.session.channels,
      reader,
      admit: (events) => void admitted.push(...events.map(({ id }) => id)),
      retainedEditIds: () => [],
    });
    try {
      await feed.ensure();
      expect(pages.length).toBe(budget === "events" ? 5 : 3);
      expect(feed.snapshot()).toMatchObject({
        status: "error",
        error: "Inbox message updates exceed the read budget. Retry inbox.",
      });
      expect(admitted).toEqual([]);
      // Failure must be retryable; no blanket pagination rejection may pass.
      pages.length = 0;
      const first = edits[0];
      if (!first) throw Error("Missing budget fixture edit");
      edits.splice(0, edits.length, { ...first, content: "bounded retry" });
      await feed.refresh();
      expect(pages).toHaveLength(2);
      expect(feed.snapshot()).toMatchObject({
        status: "ready",
      });
      expect(admitted).toEqual([target.id, first.id]);
    } finally {
      feed.dispose();
    }
  },
);

it("losing one channel mid-refresh keeps the other's row and drops the late result", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  h.live.receive([
    roster(h.relay, "other", [h.viewer.pubkey], 10),
    metadata(h.relay, "other", "Other", 10),
  ]);
  const kept = addressed(h, "kept", 20);
  const denied = message(h.alice, "other", "denied", 21, [
    ["p", h.viewer.pubkey],
  ]);
  let held: ReturnType<typeof deferred<RelayEvent[]>> | undefined;
  let reads = 0;
  h.query.mockImplementation(async ([filter]) => {
    if (filter?.["#p"]) return [kept, denied];
    if (!filter?.["#e"]) return [];
    reads++;
    return held ? held.promise : [];
  });
  const feed = h.session.inboxFeed;
  await feed.ensure();
  expect(rows(h).map((row) => row.preview)).toEqual(["denied", "kept"]);
  held = deferred();
  const work = feed.refresh();
  try {
    await vi.waitFor(() => expect(reads).toBe(2));
    h.live.receive([roster(h.relay, "other", [], 30)]);
    held.resolve([]);
    await work;
    expect(rows(h).map((row) => row.preview)).toEqual(["kept"]);
    expect(feed.snapshot().status).toBe("idle");
  } finally {
    held.resolve([]);
  }
});

it.each(["revoke-regrant", "clearCache", "dispose"] as const)(
  "an auxiliary response cannot re-admit evidence after %s",
  async (change) => {
    const h = setup();
    h.admit([h.viewer.pubkey, h.alice.pubkey]);
    const target = addressed(h, "original", 20);
    const edit = signed(h.alice, {
      kind: 40003,
      created_at: 21,
      content: "stale update",
      tags: [
        ["h", "room"],
        ["e", target.id],
      ],
    });
    const held = deferred<RelayEvent[]>();
    let reads = 0;
    h.query.mockImplementation(async ([filter]) => {
      if (filter?.["#p"]) return [target];
      if (filter?.["#e"]) {
        reads++;
        return held.promise;
      }
      return [];
    });
    const feed = h.session.inboxFeed;
    const work = feed.ensure();
    try {
      await vi.waitFor(() => expect(reads).toBe(1));
      if (change === "revoke-regrant") {
        h.admit([h.alice.pubkey], 30);
        h.admit([h.viewer.pubkey, h.alice.pubkey], 31);
      } else await h[change]();
      held.resolve([edit]);
      await work;
      expect(rows(h)).toEqual([]);
      expect(feed.snapshot()).toMatchObject({
        status: "idle",
      });
      expect(reads).toBe(1);
    } finally {
      held.resolve([]);
    }
  },
);

it("retained dependency closure checks live same-channel edit candidates of the exact addressed target", async () => {
  const h = setup();
  h.admit([h.viewer.pubkey, h.alice.pubkey]);
  const target = addressed(h, "original", 20);
  const unrelated = message(h.alice, "room", "not addressed", 21);
  const edit = (
    author: typeof h.alice,
    id: string,
    content: string,
    at: number,
  ) =>
    signed(author, {
      kind: 40003,
      created_at: at,
      content,
      tags: [
        ["h", "room"],
        ["e", id],
      ],
    });
  const originalEdit = edit(h.alice, target.id, "surviving older edit", 22);
  const newestEdit = edit(h.alice, target.id, "newest edit", 23);
  const removedEdit = edit(h.alice, target.id, "already deleted", 24);
  const wrongAuthor = edit(h.viewer, target.id, "not an author edit", 25);
  const unrelatedEdit = edit(h.alice, unrelated.id, "another target", 26);
  const deletion = signed(h.alice, {
    kind: 5,
    created_at: 27,
    content: "",
    tags: [["e", removedEdit.id]],
  });
  // All are already retained; the relay omits them from this finite query.
  h.live.receive([
    target,
    unrelated,
    originalEdit,
    newestEdit,
    removedEdit,
    wrongAuthor,
    unrelatedEdit,
    deletion,
  ]);
  expect(rows(h)[0]?.preview).toBe("newest edit");
  const filters: ReadFilter[] = [];
  h.query.mockImplementation(async ([filter]) => {
    if (!filter) return [];
    filters.push(filter);
    return filter["#p"] ? [target] : [];
  });
  await h.session.inboxFeed.ensure();
  expect(filters.filter((filter) => filter["#e"])).toEqual([
    { kinds: [40003, 5, 9005], "#e": [target.id], limit: 500 },
    {
      kinds: [5, 9005],
      "#e": [originalEdit.id, newestEdit.id, wrongAuthor.id].sort(),
      limit: 500,
    },
  ]);
  expect(h.session.inboxFeed.snapshot()).toMatchObject({
    status: "ready",
  });
  expect(rows(h)[0]?.preview).toBe("newest edit");
});

it.each(["edit", "delete"] as const)(
  "settles a pending-metadata mention's %s before revealing ordinary history",
  async (operation) => {
    const h = setup();
    const old = addressed(h, "OLD BODY", 20);
    const update = signed(h.alice, {
      kind: operation === "edit" ? 40003 : 5,
      created_at: 21,
      content: operation === "edit" ? "CURRENT BODY" : "",
      tags: [
        ["h", "room"],
        ["e", old.id],
      ],
    });
    const hold = deferred<RelayEvent[]>();
    let overlayReads = 0;
    h.query.mockImplementation(async ([filter]) => {
      if (filter?.kinds?.includes(9)) return [old];
      if (filter?.["#e"]?.includes(old.id) && filter.until === undefined) {
        overlayReads++;
        return hold.promise;
      }
      return [];
    });
    h.live.receive([
      roster(h.relay, "room", [h.viewer.pubkey, h.alice.pubkey]),
    ]);
    expect(h.session.channels.get?.("room")?.metadataPending).toBe(true);
    const feed = h.session.inboxFeed;
    const work = feed.ensure();
    try {
      await vi.waitFor(() => expect(overlayReads).toBe(1));
      hold.resolve([update]);
      await work;
      expect(feed.snapshot()).toMatchObject({
        status: "ready",
      });
      // A complete feed must not reveal stale content when metadata arrives later.
      h.live.receive([metadata(h.relay, "room", "Room")]);
      expect(rows(h).map((item) => item.preview)).toEqual(
        operation === "edit" ? ["CURRENT BODY"] : [],
      );
    } finally {
      hold.resolve([]);
      await work;
    }
  },
);
