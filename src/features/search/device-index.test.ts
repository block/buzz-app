import { afterEach, expect, test, vi } from "vitest";
import { ReadError } from "../relay/errors";
import { eventDto, type ReadFilter, type RelayEvent } from "../relay/events";
import type { LiveCallbacks } from "../relay/live";
import type { RelayData, RelaySnapshot } from "../relay/service";
import { createRelaySession } from "../relay/session";
import {
  keypair,
  message,
  metadata,
  ownedProfile,
  roster,
  signed,
  unsigned,
} from "../relay/testing";
import { type DeviceIndex, startDeviceIndex } from "./device-index";

function queryEvents(
  events: readonly RelayEvent[],
  filters: readonly ReadFilter[],
) {
  return filters.flatMap((filter) =>
    events
      .filter((event) => {
        const tagged = (name: string, values: readonly string[] | undefined) =>
          !values ||
          event.tags.some(
            ([key, value]) => key === name && values.includes(value ?? ""),
          );
        return (
          (!filter.ids || filter.ids.includes(event.id)) &&
          (!filter.kinds || filter.kinds.includes(event.kind)) &&
          (!filter.authors || filter.authors.includes(event.pubkey)) &&
          (filter.since === undefined || event.created_at >= filter.since) &&
          (filter.until === undefined || event.created_at <= filter.until) &&
          (!filter.before_id ||
            filter.until === undefined ||
            event.created_at < filter.until ||
            event.id > filter.before_id) &&
          (!filter.search ||
            filter.search
              .toLowerCase()
              .split(/\s+/)
              .every((term) =>
                event.content
                  .toLowerCase()
                  .split(/\W+/)
                  .some((word) => word.startsWith(term)),
              )) &&
          tagged("h", filter["#h"]) &&
          tagged("d", filter["#d"]) &&
          tagged("p", filter["#p"]) &&
          tagged("e", filter["#e"])
        );
      })
      .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
      .slice(
        ((filter.page ?? 1) - 1) * (filter.limit ?? 500),
        (filter.page ?? 1) * (filter.limit ?? 500),
      ),
  );
}

const viewer = keypair();
const author = keypair();
const relay = keypair();
const dispose: (() => void)[] = [];
afterEach(() => {
  for (const stop of dispose.splice(0)) stop();
  vi.useRealTimers();
});

const look = (index: DeviceIndex, query = "quartz") =>
  index
    .search(query, 20)
    .map((m) => m.text)
    .sort();

function indexFor(owner: ReturnType<typeof createRelaySession>) {
  const snapshot: RelaySnapshot = {
    status: "ready",
    generation: 1,
    scope: "community:viewer",
    session: owner.session,
  };
  const index = startDeviceIndex({
    snapshot: () => snapshot,
    subscribe: () => () => {},
  } as unknown as RelayData);
  dispose.push(index.dispose);
  return index;
}

async function fixture(events: RelayEvent[], cap?: number) {
  const all = [
    metadata(relay, "crew", "crew"),
    roster(relay, "crew", [viewer.pubkey, author.pubkey]),
    metadata(relay, "lab", "lab"),
    roster(relay, "lab", [viewer.pubkey, author.pubkey]),
    // Readable but not joined: a preview, kept out of the index.
    metadata(relay, "away", "away"),
    roster(relay, "away", [author.pubkey]),
    ...events,
  ];
  const open = async () => {
    const owner = createRelaySession({
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      media: () => undefined,
      async query(filters) {
        return queryEvents(all, filters);
      },
    });
    dispose.push(owner.dispose);
    vi.useRealTimers();
    await owner.session.channels.ensureList();
    vi.useFakeTimers();
    return owner;
  };
  const owner = await open();
  let snapshot: RelaySnapshot = {
    status: "ready",
    generation: 1,
    scope: "community:viewer",
    session: owner.session,
  };
  const listeners = new Set<() => void>();
  const data = {
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as RelayData;
  const index = startDeviceIndex(data, cap);
  dispose.push(index.dispose);
  // Let the session settle its channel list, as the app does before search.
  await vi.advanceTimersByTimeAsync(5000);
  const found = (query?: string) => look(index, query);
  return {
    all,
    owner,
    index,
    found,
    open,
    publish(next: Partial<RelaySnapshot>) {
      snapshot = { ...snapshot, ...next };
      for (const listener of listeners) listener();
    },
  };
}

test("past the cap, the oldest messages leave first", async () => {
  const now = Math.floor(Date.now() / 1000);
  // Arrival order differs from age: the oldest arrives last.
  const said = [
    message(author, "crew", "Newest quartz", now - 10),
    message(author, "crew", "Newer quartz", now - 20),
    message(author, "crew", "Older quartz", now - 30),
    message(author, "crew", "Oldest quartz", now - 40),
  ];
  const { owner, found } = await fixture(said, 3);
  for (const m of said) {
    await owner.session.read([{ ids: [m.id], limit: 1 }]);
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(found()).toEqual(["Newer quartz", "Newest quartz"]);
});

test("a deletion removes its message and keeps it out when it arrives again; one that doesn't apply removes nothing", async () => {
  const now = Math.floor(Date.now() / 1000);
  const live = message(author, "crew", "Live quartz", now - 10);
  const moderated = message(author, "crew", "Moderated quartz", now - 10);
  const kept = message(author, "lab", "Kept quartz", now - 10);
  const stranger = keypair();
  const { owner, index, found } = await fixture([
    live,
    moderated,
    kept,
    signed(author, {
      kind: 5,
      content: "",
      created_at: now,
      tags: [
        ["h", "crew"],
        ["e", live.id],
        ["k", "9"],
      ],
    }),
    signed(author, {
      kind: 9005,
      content: "",
      created_at: now,
      tags: [
        ["h", "crew"],
        ["e", moderated.id],
      ],
    }),
    signed(stranger, {
      kind: 5,
      content: "",
      created_at: now,
      tags: [
        ["h", "lab"],
        ["e", kept.id],
      ],
    }),
  ]);
  await owner.session.read([
    { ids: [live.id, moderated.id, kept.id], limit: 3 },
  ]);
  await vi.advanceTimersByTimeAsync(0);
  expect(found()).toEqual(["Kept quartz", "Live quartz", "Moderated quartz"]);
  await owner.session.read([{ kinds: [5, 9005], limit: 10 }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(found()).toEqual(["Kept quartz"]);
  expect(index.has(live.id)).toBe(false);
  await owner.session.read([{ ids: [live.id], limit: 1 }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(found()).toEqual(["Kept quartz"]);
  owner.clearCache();
  expect(found()).toEqual([]);
});

test("matches and shows a message's latest edit, whichever arrives first", async () => {
  const now = Math.floor(Date.now() / 1000);
  const first = message(author, "crew", "Friday quartz", now - 30);
  const second = message(author, "crew", "Draft quartz", now - 20);
  const edit = (
    by: typeof author,
    target: RelayEvent,
    content: string,
    created_at: number,
  ) =>
    signed(by, {
      kind: 40003,
      content,
      created_at,
      tags: [
        ["h", "crew"],
        ["e", target.id],
      ],
    });
  const monday = edit(author, first, "Monday quartz", now - 5);
  const sunday = edit(author, first, "Sunday quartz", now - 10);
  const hijack = edit(viewer, first, "Hijacked quartz", now);
  const final = edit(author, second, "Final quartz", now - 5);
  const bot = keypair();
  const output = message(bot, "crew", "Token quartz", now - 40);
  const redacted = edit(viewer, output, "Done quartz", now - 5);
  const next = message(bot, "crew", "Next quartz", now - 3);
  const profile = eventDto(await ownedProfile(bot, viewer));
  const { all, owner, found } = await fixture([
    first,
    second,
    monday,
    sunday,
    hijack,
    final,
    output,
    redacted,
    next,
  ]);
  const receive = async (...events: RelayEvent[]) => {
    await owner.session.read([
      { ids: events.map(({ id }) => id), limit: events.length },
    ]);
    await vi.advanceTimersByTimeAsync(0);
  };
  await receive(first);
  expect(found()).toEqual(["Friday quartz"]);
  await receive(monday);
  // An older edit and someone else's newer one change nothing.
  await receive(sunday);
  await receive(hijack);
  expect(found()).toEqual(["Monday quartz"]);
  expect(found("friday")).toEqual([]);
  await receive(second, final);
  expect(found()).toEqual(["Final quartz", "Monday quartz"]);
  // An owner's edit of their agent's message applies once the agent's profile
  // names its owner, though that changes no name.
  await receive(output, redacted);
  expect(found("token")).toEqual(["Token quartz"]);
  all.push(profile);
  await receive(profile);
  await vi.waitFor(() =>
    expect(owner.session.profiles.owner?.(bot.pubkey)).toBe(viewer.pubkey),
  );
  // A later message by the agent, indexed first, doesn't hide the change.
  await receive(next);
  expect(found("next")).toEqual(["Next quartz"]);
  // Names and owners that arrive reach the index within a second.
  await vi.advanceTimersByTimeAsync(1000);
  expect(found("token")).toEqual([]);
  expect(found("done")).toEqual(["Done quartz"]);
});

test("a new session empties the index and fills it from its own traffic; signing out empties it", async () => {
  const now = Math.floor(Date.now() / 1000);
  const crew = message(author, "crew", "Crew quartz", now - 60);
  const later = message(author, "crew", "Later quartz", now - 30);
  const { owner, found, publish, open } = await fixture([crew, later]);
  await owner.session.read([{ ids: [crew.id], limit: 1 }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(found()).toEqual(["Crew quartz"]);
  const next = await open();
  publish({ status: "connecting" });
  publish({ status: "ready", generation: 2, session: next.session });
  expect(found()).toEqual([]);
  await vi.advanceTimersByTimeAsync(5000);
  await next.session.read([{ ids: [later.id], limit: 1 }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(found()).toEqual(["Later quartz"]);
  publish({ status: "disconnected" });
  expect(found()).toEqual([]);
});

test("keeps deletion tombstones across cache clear so reconnect does not resurrect remotely deleted own sends", async () => {
  const now = Math.floor(Date.now() / 1000);
  const ownMsg = message(viewer, "crew", "Own quartz message", now - 20);
  const all: RelayEvent[] = [
    metadata(relay, "crew", "crew"),
    roster(relay, "crew", [viewer.pubkey, author.pubkey]),
  ];
  let live!: LiveCallbacks;
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      media: () => undefined,
      writer: {
        sign: async (template) => signed(viewer, template),
        publish: async () => {},
      },
      async query(filters) {
        return queryEvents(all, filters);
      },
      subscribe(callbacks) {
        live = callbacks;
        return { update() {}, retry() {}, dispose() {} };
      },
    },
    {
      outboxStorage: {
        load: async () => [
          { event: ownMsg, signed: ownMsg, delivery: "accepted" },
        ],
        save() {},
      },
    },
  );
  dispose.push(owner.dispose);
  live.state({ status: "connected", routes: [] });
  owner.session.channels.ensureList();
  await vi.waitFor(() =>
    expect(owner.session.channels.list().status).toBe("ready"),
  );

  const index = indexFor(owner);

  await vi.waitFor(() => expect(look(index)).toEqual(["Own quartz message"]));

  const deletion = signed(viewer, {
    kind: 5,
    content: "",
    created_at: now - 10,
    tags: [
      ["h", "crew"],
      ["e", ownMsg.id],
    ],
  });
  live.receive([deletion], { phase: "live", channelId: "crew" });
  expect(look(index)).toEqual([]);

  await owner.clearCache();
  expect(look(index)).toEqual([]);

  live.state({ status: "connecting", routes: [] });
  expect(look(index)).toEqual([]);
});

test("evicts all messages on denyAll and only the denied channel on denyChannel when channel list is in error", async () => {
  const now = Math.floor(Date.now() / 1000);
  const crewMsg = message(author, "crew", "Crew quartz", now - 60);
  const labMsg = message(author, "lab", "Lab quartz", now - 60);
  const all: RelayEvent[] = [
    metadata(relay, "crew", "crew"),
    roster(relay, "crew", [viewer.pubkey, author.pubkey]),
    metadata(relay, "lab", "lab", 1_700_000_000, [["private"]]),
    roster(relay, "lab", [viewer.pubkey, author.pubkey]),
    crewMsg,
    labMsg,
  ];
  let rosterError: Error | undefined;
  let denyLabRead = false;
  const openSession = async () => {
    const owner = createRelaySession({
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      media: () => undefined,
      async query(filters) {
        if (rosterError && filters.some((f) => f.kinds?.includes(39002))) {
          throw rosterError;
        }
        if (denyLabRead && filters.some((f) => f["#h"]?.includes("lab"))) {
          throw new ReadError(
            "denied",
            "restricted: not a channel member",
            403,
          );
        }
        return queryEvents(all, filters);
      },
    });
    dispose.push(owner.dispose);
    owner.session.channels.ensureList();
    await vi.waitFor(() =>
      expect(owner.session.channels.list().status).toBe("ready"),
    );
    const index = indexFor(owner);
    await owner.session.read([{ ids: [crewMsg.id, labMsg.id], limit: 2 }]);
    return { owner, index };
  };

  const first = await openSession();
  expect(look(first.index)).toEqual(["Crew quartz", "Lab quartz"]);
  rosterError = new ReadError("denied", "restricted: denied", 403);
  first.owner.session.channels.refreshList?.();
  await vi.waitFor(() =>
    expect(first.owner.session.channels.list().status).toBe("error"),
  );
  expect(look(first.index)).toEqual([]);

  rosterError = undefined;
  const second = await openSession();
  expect(look(second.index)).toEqual(["Crew quartz", "Lab quartz"]);
  rosterError = new ReadError("unavailable", "Relay read failed (500)", 500);
  second.owner.session.channels.refreshList?.();
  await vi.waitFor(() =>
    expect(second.owner.session.channels.list().status).toBe("error"),
  );
  denyLabRead = true;
  second.owner.session.channels.ensure("lab");
  await vi.waitFor(() =>
    expect(second.owner.session.channels.revoked?.("lab")).toBe(true),
  );
  expect(second.owner.session.channels.list().status).toBe("error");
  expect(look(second.index)).toEqual(["Crew quartz"]);
});

test("holds messages only in channels you're in: once the list loads, once you join, and until you leave", async () => {
  const now = Math.floor(Date.now() / 1000);
  const earlyOne = message(author, "crew", "Early one quartz", now - 30);
  const earlyTwo = message(author, "crew", "Early two quartz", now - 20);
  const preview = message(author, "away", "Preview away quartz", now - 10);
  const listEvents: RelayEvent[] = [
    metadata(relay, "crew", "crew"),
    roster(relay, "crew", [viewer.pubkey, author.pubkey]),
    metadata(relay, "away", "away", 1_700_000_000, [["public"]]),
    roster(relay, "away", [author.pubkey]),
  ];
  let resolveList!: () => void;
  const listGate = new Promise<void>((resolve) => {
    resolveList = resolve;
  });
  let live!: LiveCallbacks;
  const owner = createRelaySession({
    viewer: viewer.pubkey,
    relayAuthor: relay.pubkey,
    media: () => undefined,
    async query(filters) {
      if (
        filters.some(
          (filter) =>
            filter.kinds?.includes(39000) || filter.kinds?.includes(39002),
        )
      ) {
        await listGate;
        return queryEvents(listEvents, filters);
      }
      return [];
    },
    subscribe(callbacks) {
      live = callbacks;
      return { update() {}, retry() {}, dispose() {} };
    },
  });
  dispose.push(owner.dispose);
  live.state({ status: "connected", routes: [] });
  owner.session.channels.ensureList();

  const index = indexFor(owner);

  live.receive([earlyOne, earlyTwo], { phase: "live", channelId: "crew" });
  expect(look(index)).toEqual([]);

  resolveList();
  await vi.waitFor(() =>
    expect(owner.session.channels.list().status).toBe("ready"),
  );
  expect(look(index)).toEqual(["Early one quartz", "Early two quartz"]);

  live.receive([
    metadata(relay, "away", "away", 1_700_000_000, [["public"]]),
    roster(relay, "away", [author.pubkey]),
  ]);
  live.receive([preview], { phase: "live", channelId: "away" });
  expect(look(index)).toEqual(["Early one quartz", "Early two quartz"]);

  live.receive([roster(relay, "away", [author.pubkey, viewer.pubkey], now)]);
  expect(look(index)).toEqual([
    "Early one quartz",
    "Early two quartz",
    "Preview away quartz",
  ]);

  live.receive([roster(relay, "away", [author.pubkey], now + 1)]);
  expect(look(index)).toEqual(["Early one quartz", "Early two quartz"]);
  expect(index.has(preview.id)).toBe(false);
});

test("a dropped connection leaves the newest 2,000 messages", async () => {
  const now = Math.floor(Date.now() / 1000);
  let live!: LiveCallbacks;
  const all = [
    metadata(relay, "crew", "crew"),
    roster(relay, "crew", [viewer.pubkey, author.pubkey]),
  ];
  const owner = createRelaySession({
    viewer: viewer.pubkey,
    relayAuthor: relay.pubkey,
    media: () => undefined,
    query: async (filters) => queryEvents(all, filters),
    subscribe(callbacks) {
      live = callbacks;
      return { update() {}, retry() {}, dispose() {} };
    },
  });
  dispose.push(owner.dispose);
  live.state({ status: "connected", routes: [] });
  owner.session.channels.ensureList();
  await vi.waitFor(() =>
    expect(owner.session.channels.list().status).toBe("ready"),
  );
  const index = indexFor(owner);
  const said = Array.from({ length: 2_001 }, (_, i) =>
    unsigned(author, {
      kind: 9,
      content: `Entry ${i} quartz`,
      created_at: now - 5_000 + i,
      tags: [["h", "crew"]],
    }),
  );
  live.receive(said, { phase: "live", channelId: "crew" });
  live.state({ status: "connecting", routes: [] });
  expect(said.filter(({ id }) => index.has(id))).toEqual(said.slice(1));
  expect(look(index, "2000")).toEqual(["Entry 2000 quartz"]);
});
