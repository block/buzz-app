import { afterEach, expect, it, vi } from "vitest";
import { createCacheDatabase } from "./cache-idb";
import { installFakeIndexedDb } from "./fake-idb";
import {
  createPublicDirectoryPersistence,
  PUBLIC_DIRECTORY_MAX_AGE,
  type SavedPublicDirectory,
} from "./public-directory-persistence";

afterEach(() => vi.unstubAllGlobals());

const RELAY = "a".repeat(64);
const AUTHORITY = "c".repeat(64);

const snapshot = (
  overrides: Partial<SavedPublicDirectory> = {},
): SavedPublicDirectory => ({
  relayAuthor: RELAY,
  fullAt: 1_700_000_000_000,
  started: 1_700_000_060_000,
  channels: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      eventId: "1".repeat(64),
      createdAt: 1_700_000_010,
      name: "general",
      channelType: "stream",
      membershipAuthority: AUTHORITY,
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      eventId: "2".repeat(64),
      createdAt: 1_700_000_020,
      name: "retro-archive",
      channelType: "forum",
      archived: true,
    },
  ],
  ...overrides,
});

async function injectRecord(scope: string, record: Record<string, unknown>) {
  const rawDb = createCacheDatabase("buzz-public-directory-v1", 1, () => {});
  try {
    await rawDb.transact<void>("readwrite", "directories", (tx, done) => {
      tx.objectStore("directories").put({
        scope,
        version: 1,
        relayAuthor: RELAY,
        fullAt: 1_700_000_000_000,
        started: 1_700_000_060_000,
        bytes: 100,
        ...record,
      });
      done(undefined);
    });
  } finally {
    rawDb.close();
  }
}

it("persists trimmed channels across restarts, removes individual IDs, evicts on overflow, and treats close() as final", async () => {
  installFakeIndexedDb((name, value) => vi.stubGlobal(name, value));
  const writer = createPublicDirectoryPersistence("viewer:https://a.example");
  const other = createPublicDirectoryPersistence("viewer:https://b.example");
  const saved = snapshot();
  try {
    await writer.write(saved, saved.started);
    expect(await writer.usage()).toBeGreaterThan(0);
    expect(await other.usage()).toBe(0);

    writer.close();
    // close() is final: post-close writes and reads do not reopen the database.
    await writer.write(
      snapshot({ started: saved.started + 5_000 }),
      saved.started + 5_000,
    );
    expect(await writer.read(RELAY, saved.started + 6_000)).toBeUndefined();

    const reader = createPublicDirectoryPersistence("viewer:https://a.example");
    try {
      expect(await reader.read(RELAY, saved.started + 1_000)).toEqual(saved);
      expect(await other.read(RELAY, saved.started + 1_000)).toBeUndefined();

      await reader.remove(
        ["22222222-2222-4222-8222-222222222222"],
        saved.started + 2_000,
      );
      expect(
        (await reader.read(RELAY, saved.started + 3_000))?.channels.map(
          ({ id }) => id,
        ),
      ).toEqual(["11111111-1111-4111-8111-111111111111"]);

      // Declining an oversized write evicts the stale snapshot instead of pinning it.
      await reader.write(
        {
          relayAuthor: RELAY,
          fullAt: saved.started + 10_000,
          started: saved.started + 10_000,
          channels: Array.from({ length: 20_001 }, (_, i) => ({
            id: `chan-${i}`,
            eventId: "1".repeat(64),
            createdAt: 1_700_000_000,
            name: `c-${i}`,
          })),
        },
        saved.started + 10_000,
      );
      expect(await reader.read(RELAY, saved.started + 11_000)).toBeUndefined();
    } finally {
      reader.close();
    }
  } finally {
    other.close();
  }
});

it("fences cross-window pre-clear deltas by fullAt, recovers from rolled-back clear markers, and rejects invalid rows", async () => {
  installFakeIndexedDb((name, value) => vi.stubGlobal(name, value));
  const scope = "viewer:https://a.example";
  const winA = createPublicDirectoryPersistence(scope);
  const winB = createPublicDirectoryPersistence(scope);
  try {
    await winB.clear(1_700_000_070_000);

    // Pre-clear fullAt is rejected even when started moved past clear.
    await winA.write(
      snapshot({ fullAt: 1_700_000_000_000, started: 1_700_000_100_000 }),
      1_700_000_100_000,
    );
    expect(await winB.read(RELAY, 1_700_000_101_000)).toBeUndefined();

    // Post-clear full baseline saves cleanly.
    const postClear = snapshot({
      fullAt: 1_700_000_110_000,
      started: 1_700_000_110_000,
    });
    await winA.write(postClear, 1_700_000_111_000);
    expect(await winB.read(RELAY, 1_700_000_112_000)).toEqual(postClear);

    // Wrong relay key, expired baseline, and clock rollback are rejected.
    expect(await winA.read("b".repeat(64), 1_700_000_112_000)).toBeUndefined();
    expect(
      await winA.read(RELAY, postClear.fullAt + PUBLIC_DIRECTORY_MAX_AGE),
    ).toBeUndefined();
    expect(await winA.read(RELAY, postClear.started - 1)).toBeUndefined();

    // Far-future clearedAt cannot permanently wedge persistence.
    await injectRecord(scope, {
      clearedAt: 1e300,
      bytes: 0,
      channels: undefined,
    });
    const recovered = snapshot({
      fullAt: 1_700_000_120_000,
      started: 1_700_000_120_000,
    });
    await winA.write(recovered, 1_700_000_121_000);
    expect(await winA.read(RELAY, 1_700_000_122_000)).toEqual(recovered);

    // Non-hex eventId, tampered future timestamp, and duplicate IDs are rejected.
    for (const bad of [
      [["id-1", "not-hex", 1_700_000_000, "chan", 1]],
      [["id-1", "1".repeat(64), 1e300, "chan", 1]],
      [
        ["dup", "1".repeat(64), 1_700_000_000, "chan-a", 1],
        ["dup", "2".repeat(64), 1_700_000_001, "chan-b", 1],
      ],
    ]) {
      await injectRecord(scope, { channels: bad });
      expect(await winA.read(RELAY, 1_700_000_122_000)).toBeUndefined();
    }

    // Usage clamps tampered oversized byte metadata.
    await injectRecord(scope, {
      bytes: 999_999_999,
      channels: [["id-1", "1".repeat(64), 1_700_000_000, "chan", 1]],
    });
    expect(await winA.usage()).toBe(16 * 1024 * 1024);
  } finally {
    winA.close();
    winB.close();
  }
});
