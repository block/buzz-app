import { afterEach, expect, test, vi } from "vitest";
import { intentWire, parseActivityRow, type ActivityRow } from "./activity-api";
import { carryIntents, muteIntents } from "./activity-carryover";
import {
  createHeal,
  HEAL_JITTER_MS,
  healIntents,
  type HealSource,
  localMessageMarked,
} from "./activity-heal";
import { createActivityStore } from "./activity-store";
import {
  applied,
  CHANNEL,
  conversationRow,
  DM,
  memoryStorage,
  ROOT,
  scriptedRelay,
  totals,
} from "./activity-relay-fixture";
import { overrideActive, type ReadState } from "./read-state-model";
import { UNRESOLVED_ROOT } from "./read-state-storage";
import vectors from "./relay-unread-vectors.json";
import type { UnreadCapability, UnreadSnapshot } from "./unread";

afterEach(() => vi.useRealTimers());

type HealVector = (typeof vectors.heal)[number] & {
  channel_override?: {
    set: number;
    clear: number;
    baseline: number;
    frontier: number;
  };
};

/** NIP-RS as a vector describes it: the row's manual unread is this
 * device's own mark (`scope`) or a synced channel unread judged by the real
 * rule, and `message` is a message in the scope marked unread here. */
function vectorSource(vector: HealVector): HealSource {
  const override = vector.channel_override;
  const manual =
    vector.local_unread === "scope"
      ? "local-only"
      : override && overrideActive(override, override.frontier)
        ? "remote"
        : "none";
  return {
    base: {
      snapshot: () => ({ manual }) as UnreadSnapshot,
    } as unknown as UnreadCapability,
    own: () => vector.own as Record<string, number>,
    messageMarked: () => vector.local_unread === "message",
  };
}

const row = (wire: unknown) => parseActivityRow(wire) as ActivityRow;

test.each(vectors.heal.map((vector) => [vector.name, vector] as const))(
  "shared heal vector %s",
  (_, vector) => {
    const intents = healIntents([row(vector.row)], vectorSource(vector));
    expect(intents.map(intentWire)).toEqual(vector.expect);
  },
);

type CarryVector = (typeof vectors.carry)[number];

/** NIP-RS as the carryover reads it, from a vector's channels. */
function carryBase(vector: CarryVector) {
  const channel = (id: string) =>
    vector.channels.find((entry) => entry.id === id);
  return {
    snapshot: ({ channelId }: { channelId: string }) => {
      const nip = channel(channelId)?.nip_rs;
      return {
        observedCount: nip?.observed ?? 0,
        attentionCount: nip?.attention ?? 0,
        coverage: "observed",
        freshness: "observed",
        sampled: true,
        manual: nip?.manual ?? "none",
        row: {
          observedCount: nip?.observed ?? 0,
          attentionCount: nip?.attention ?? 0,
          threadCount: 0,
          markedCount: nip?.marked ?? 0,
        },
      } as UnreadSnapshot;
    },
    activity: (channelId: string) => ({
      items: (channel(channelId)?.threads ?? []).map((thread) => ({
        channelId,
        rootId: thread.root,
        unreadCount: thread.unread_count,
      })),
    }),
  } as unknown as UnreadCapability;
}

test.each(vectors.carry.map((vector) => [vector.name, vector] as const))(
  "shared carry vector %s",
  async (_, vector) => {
    const relay = scriptedRelay();
    relay.read({
      rows: vector.rows,
      totals: totals(),
      next: null,
      marker: "1.0",
    });
    const store = createActivityStore({
      host: relay.host,
      storage: memoryStorage(),
    });
    await store.sync();
    const muted = new Set(
      vector.channels.filter((entry) => entry.muted).map((entry) => entry.id),
    );
    const source = {
      base: carryBase(vector),
      readState: () => vector.state as unknown as ReadState,
      channels: () =>
        vector.channels.map((entry) => ({ id: entry.id, dm: entry.dm })),
      confirmed: () => true,
      muted: () => muted,
    };
    expect(muteIntents(muted, store).map(intentWire)).toEqual(
      vector.expect_mutes,
    );
    expect(carryIntents(source, store).map(intentWire)).toEqual(vector.expect);
  },
);

const READ = 1796742805;
const savedList = (flags: Record<string, boolean>) =>
  memoryStorage({
    v: 1,
    marker: "1.0",
    rows: [conversationRow(CHANNEL), conversationRow(DM, { kind: "dm" })],
    totals: totals({ channel: 1, dm: 1 }),
    mutesMoved: true,
    ...flags,
  });

function healSource(
  status: "reconciled" | "error" = "reconciled",
  own: Record<string, number> = { [CHANNEL]: READ },
): HealSource {
  return {
    base: {
      sync: () => ({
        capability: "frontier-sync",
        status,
        completeness: status === "error" ? "unknown" : "snapshot",
      }),
      ensure: async () => {},
      snapshot: () => ({ manual: "none" }),
    } as unknown as UnreadCapability,
    own: () => own,
    messageMarked: () => false,
  };
}

const since = { rows: [], totals: null, marker: "2.0" };
const sentIntents = (relay: ReturnType<typeof scriptedRelay>) =>
  relay
    .writes()
    .map((request) => (request.body as { intents: unknown[] }).intents);

test("on a later start the heal waits out its jitter, marks once and is saved", async () => {
  vi.useFakeTimers();
  const relay = scriptedRelay();
  const storage = savedList({ carried: true });
  const store = createActivityStore({ host: relay.host, storage });
  relay.read(since);
  await store.sync();
  const heal = createHeal(healSource(), store, () => 0.5);
  await heal.run();
  expect(relay.writes()).toEqual([]);
  relay.write(applied(1));
  relay.read(since);
  await vi.advanceTimersByTimeAsync(HEAL_JITTER_MS / 2);
  await heal.run();
  // Only the channel this device's own reads cover; the DM has none.
  expect(sentIntents(relay)).toEqual([
    [
      {
        type: "mark_through",
        target: { channel_id: CHANNEL },
        message_id: "a".repeat(64),
      },
    ],
  ]);
  expect(store.snapshot().healed).toBe(true);
  expect(storage.value).toMatchObject({ carried: true, healed: true });
  await heal.run();
  const restarted = createActivityStore({ host: relay.host, storage });
  relay.read(since);
  await restarted.sync();
  await createHeal(healSource(), restarted, () => 0).run();
  await vi.advanceTimersByTimeAsync(HEAL_JITTER_MS);
  expect(relay.writes()).toHaveLength(1);
});

test("the heal never runs in the start that carried, before a read answers, or before NIP-RS settles", async () => {
  vi.useFakeTimers();
  const relay = scriptedRelay();
  const fresh = createActivityStore({
    host: relay.host,
    storage: savedList({ carried: false }),
  });
  relay.read(since);
  await fresh.sync();
  fresh.settleCarryover();
  await createHeal(healSource(), fresh, () => 0).run();

  const unread = createActivityStore({
    host: relay.host,
    storage: savedList({ carried: true }),
  });
  await createHeal(healSource(), unread, () => 0).run();
  relay.read(since);
  await unread.sync();
  await createHeal(healSource("error"), unread, () => 0).run();
  await vi.advanceTimersByTimeAsync(HEAL_JITTER_MS);
  expect(relay.writes()).toEqual([]);
  expect(fresh.snapshot().healed).toBe(false);
  expect(unread.snapshot().healed).toBe(false);
});

test("an unknown outcome is resent with the same operands, and the heal settles once it is known", async () => {
  vi.useFakeTimers();
  const relay = scriptedRelay();
  const store = createActivityStore({
    host: relay.host,
    storage: savedList({ carried: true }),
  });
  relay.read(since);
  await store.sync();
  const heal = createHeal(healSource(), store, () => 0);
  await heal.run();
  relay.write({ outcomes: [{ status: "unknown", retryable: true }] });
  relay.read(since);
  relay.write(applied(1, [conversationRow(CHANNEL, { unread: false })]));
  await vi.advanceTimersByTimeAsync(0);
  await heal.run();
  expect(store.snapshot().healed).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);
  await heal.run();
  const [first, again] = sentIntents(relay);
  expect(again).toEqual(first);
  expect(sentIntents(relay)).toHaveLength(2);
  expect(store.snapshot().healed).toBe(true);
});

test("a message mark counts in its channel and thread, a pending thread lookup in every thread, an unknown channel nowhere", () => {
  const other = "f".repeat(64);
  const marks = (
    covers: Record<string, readonly [number, number, string, string]>,
    homes: Record<string, string> = {},
  ) => ({
    localUnreadKeys: () => [
      ...Object.keys(covers),
      ...Object.keys(homes).map((id) => `msg:${id}`),
      "thread:x",
    ],
    localCover: (key: string) => covers[key],
    home: (id: string) => homes[id],
  });
  const inThread = marks({ [`msg:${"1".repeat(64)}`]: [1, 0, CHANNEL, ROOT] });
  expect(
    localMessageMarked(inThread, { channelId: CHANNEL, rootId: ROOT }),
  ).toBe(true);
  expect(
    localMessageMarked(inThread, { channelId: CHANNEL, rootId: other }),
  ).toBe(false);
  expect(localMessageMarked(inThread, { channelId: CHANNEL })).toBe(true);
  expect(localMessageMarked(inThread, { channelId: DM })).toBe(false);
  const pending = marks({
    [`msg:${"2".repeat(64)}`]: [1, 0, CHANNEL, UNRESOLVED_ROOT],
  });
  expect(
    localMessageMarked(pending, { channelId: CHANNEL, rootId: other }),
  ).toBe(true);
  const timeline = marks({ [`msg:${"3".repeat(64)}`]: [1, 0, CHANNEL, ""] });
  expect(
    localMessageMarked(timeline, { channelId: CHANNEL, rootId: ROOT }),
  ).toBe(false);
  expect(
    localMessageMarked(marks({}, { ["4".repeat(64)]: DM }), { channelId: DM }),
  ).toBe(true);
  expect(localMessageMarked(marks({}), { channelId: CHANNEL })).toBe(false);
});
