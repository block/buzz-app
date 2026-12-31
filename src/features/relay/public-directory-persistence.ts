/** Device-local cache of trimmed open-channel directory candidates, scoped per
 * `(viewer, relay)` in its own IndexedDB database so Stable builds are
 * unaffected. Candidates never grant access: every search hit still resolves
 * fresh relay-signed metadata and rosters before previewing. */

import { byteSize } from "./budget";
import { createCacheDatabase } from "./cache-idb";

const DB = "buzz-public-directory-v1";
const STORE = "directories";
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_CHANNELS = 20_000;
const DB_TIMEOUT_MS = 5_000;
/** Tolerate up to 24h of device/relay clock skew while rejecting tampered
 * far-future timestamps that could outrank legitimate relay updates. */
const MAX_FUTURE_CREATED_AT_SEC = 86_400;
/** Ignore a persisted clear fence far in the future (clock rollback or local
 * tampering) so persistence cannot be permanently wedged. */
const MAX_FUTURE_CLEARED_AT_MS = 60_000;

/** How long a full open-channel directory baseline may serve incremental deltas
 * before a full scan reconciles deletions, unlistings and privacy changes. */
export const PUBLIC_DIRECTORY_MAX_AGE = 2 * 60 * 60_000;

const FLAG_STREAM = 1;
const FLAG_FORUM = 2;
const FLAG_ARCHIVED = 4;
const HEX_64 = /^[0-9a-f]{64}$/;

export type SavedPublicDirectoryEntry = Readonly<{
  id: string;
  eventId: string;
  createdAt: number;
  name: string;
  channelType?: "stream" | "forum";
  archived?: true;
  membershipAuthority?: string;
}>;

export type SavedPublicDirectory = Readonly<{
  relayAuthor: string;
  fullAt: number;
  started: number;
  channels: readonly SavedPublicDirectoryEntry[];
}>;

export interface PublicDirectoryPersistence {
  read(
    relayAuthor: string,
    now?: number,
  ): Promise<SavedPublicDirectory | undefined>;
  write(snapshot: SavedPublicDirectory, now?: number): Promise<void>;
  /** Removes specific channel IDs from the persisted list without discarding
   * the rest of the directory. */
  remove(ids: readonly string[], now?: number): Promise<void>;
  clear(now?: number): Promise<void>;
  usage(): Promise<number>;
  close(): void;
}

type PackedEntry =
  | [
      id: string,
      eventId: string,
      createdAt: number,
      name: string,
      flags: number,
    ]
  | [
      id: string,
      eventId: string,
      createdAt: number,
      name: string,
      flags: number,
      membershipAuthority: string,
    ];

type StoredDirectoryRecord = {
  scope: string;
  version: 1;
  relayAuthor: string;
  fullAt: number;
  started: number;
  bytes: number;
  clearedAt?: number;
  channels: PackedEntry[];
};

type ClearedFenceRecord = {
  scope: string;
  version: 1;
  clearedAt: number;
  bytes: 0;
  channels?: undefined;
};

type StoredRecord = StoredDirectoryRecord | ClearedFenceRecord;

function hasIndexedDb() {
  return (
    typeof indexedDB !== "undefined" && typeof indexedDB.open === "function"
  );
}

function packEntry(entry: SavedPublicDirectoryEntry): PackedEntry {
  const flags =
    (entry.channelType === "stream"
      ? FLAG_STREAM
      : entry.channelType === "forum"
        ? FLAG_FORUM
        : 0) | (entry.archived ? FLAG_ARCHIVED : 0);
  return entry.membershipAuthority
    ? [
        entry.id,
        entry.eventId,
        entry.createdAt,
        entry.name,
        flags,
        entry.membershipAuthority,
      ]
    : [entry.id, entry.eventId, entry.createdAt, entry.name, flags];
}

function unpackEntry(
  raw: unknown,
  maxCreatedAt: number,
): SavedPublicDirectoryEntry | undefined {
  if (!Array.isArray(raw) || raw.length < 5 || raw.length > 6) return undefined;
  const [id, eventId, createdAt, name, flags, authority] = raw;
  if (
    typeof id !== "string" ||
    !id ||
    typeof eventId !== "string" ||
    !HEX_64.test(eventId) ||
    typeof createdAt !== "number" ||
    !Number.isSafeInteger(createdAt) ||
    createdAt < 0 ||
    createdAt > maxCreatedAt ||
    typeof name !== "string" ||
    !name ||
    typeof flags !== "number" ||
    !Number.isSafeInteger(flags) ||
    flags < 0 ||
    flags > (FLAG_STREAM | FLAG_FORUM | FLAG_ARCHIVED) ||
    ((flags & FLAG_STREAM) !== 0 && (flags & FLAG_FORUM) !== 0)
  )
    return undefined;
  if (
    authority !== undefined &&
    (typeof authority !== "string" || !HEX_64.test(authority))
  )
    return undefined;
  const channelType =
    flags & FLAG_STREAM
      ? ("stream" as const)
      : flags & FLAG_FORUM
        ? ("forum" as const)
        : undefined;
  return {
    id,
    eventId,
    createdAt,
    name,
    ...(channelType ? { channelType } : {}),
    ...(flags & FLAG_ARCHIVED ? { archived: true as const } : {}),
    ...(authority ? { membershipAuthority: authority } : {}),
  };
}

function isDirectoryRecord(
  record: StoredRecord | undefined,
): record is StoredDirectoryRecord {
  return !!record && record.version === 1 && Array.isArray(record.channels);
}

function validClearedAt(record: StoredRecord | undefined, now: number) {
  return record &&
    typeof record.clearedAt === "number" &&
    Number.isSafeInteger(record.clearedAt) &&
    record.clearedAt >= 0 &&
    record.clearedAt <= now + MAX_FUTURE_CLEARED_AT_MS
    ? record.clearedAt
    : undefined;
}

function clearPreservingFence(
  store: IDBObjectStore,
  scope: string,
  clearedAt: number | undefined,
) {
  if (clearedAt !== undefined)
    store.put({
      scope,
      version: 1,
      clearedAt,
      bytes: 0,
    } satisfies ClearedFenceRecord);
  else store.delete(scope);
}

export function createPublicDirectoryPersistence(
  scope: string,
): PublicDirectoryPersistence {
  const db = hasIndexedDb()
    ? createCacheDatabase(
        DB,
        1,
        (opened) => {
          if (!opened.objectStoreNames.contains(STORE))
            opened.createObjectStore(STORE, { keyPath: "scope" });
        },
        DB_TIMEOUT_MS,
      )
    : undefined;
  let closed = false;

  return {
    async read(relayAuthor, now = Date.now()) {
      if (closed || !db || !relayAuthor) return undefined;
      const record = await db.transact<StoredRecord | undefined>(
        "readonly",
        STORE,
        (tx, done, then) => then(tx.objectStore(STORE).get(scope), done),
      );
      if (
        closed ||
        !isDirectoryRecord(record) ||
        record.scope !== scope ||
        record.relayAuthor !== relayAuthor ||
        !Number.isFinite(record.fullAt) ||
        !Number.isFinite(record.started) ||
        record.started > now ||
        record.fullAt > record.started ||
        now - record.fullAt >= PUBLIC_DIRECTORY_MAX_AGE ||
        !Number.isSafeInteger(record.bytes) ||
        record.bytes < 0 ||
        record.bytes > MAX_BYTES ||
        record.channels.length > MAX_CHANNELS
      )
        return undefined;
      const clearedAt = validClearedAt(record, now);
      if (clearedAt !== undefined && record.fullAt <= clearedAt)
        return undefined;
      const maxCreatedAt = Math.floor(now / 1000) + MAX_FUTURE_CREATED_AT_SEC;
      const seen = new Set<string>();
      const channels: SavedPublicDirectoryEntry[] = [];
      for (const raw of record.channels) {
        const entry = unpackEntry(raw, maxCreatedAt);
        if (!entry || seen.has(entry.id)) return undefined;
        seen.add(entry.id);
        channels.push(entry);
      }
      if (byteSize(record) > MAX_BYTES) return undefined;
      return {
        relayAuthor: record.relayAuthor,
        fullAt: record.fullAt,
        started: record.started,
        channels,
      };
    },

    async write(snapshot, now = Date.now()) {
      if (
        closed ||
        !db ||
        !snapshot.relayAuthor ||
        !Number.isFinite(snapshot.fullAt) ||
        !Number.isFinite(snapshot.started) ||
        snapshot.fullAt > snapshot.started ||
        snapshot.started > now + MAX_FUTURE_CLEARED_AT_MS
      )
        return;
      const payload =
        snapshot.channels.length <= MAX_CHANNELS
          ? {
              scope,
              version: 1 as const,
              relayAuthor: snapshot.relayAuthor,
              fullAt: snapshot.fullAt,
              started: snapshot.started,
              channels: snapshot.channels.map(packEntry),
            }
          : undefined;
      const bytes = payload ? byteSize(payload) : MAX_BYTES + 1;

      await db.transact<void>("readwrite", STORE, (tx, done, then) => {
        const store = tx.objectStore(STORE);
        then(
          store.get(scope) as IDBRequest<StoredRecord | undefined>,
          (existing) => {
            if (closed) return done(undefined);
            const clearedAt = validClearedAt(existing, now);
            // Compare fullAt (not started) so another window's delta built on
            // a pre-clear baseline cannot resurrect cleared channels.
            if (clearedAt !== undefined && snapshot.fullAt <= clearedAt)
              return done(undefined);
            if (!payload || bytes > MAX_BYTES) {
              clearPreservingFence(store, scope, clearedAt);
              return done(undefined);
            }
            store.put({
              ...payload,
              bytes,
              ...(clearedAt !== undefined ? { clearedAt } : {}),
            } satisfies StoredDirectoryRecord);
            done(undefined);
          },
        );
      });
    },

    async remove(ids, now = Date.now()) {
      if (closed || !db || !ids.length) return;
      const drop = new Set(ids);
      await db.transact<void>("readwrite", STORE, (tx, done, then) => {
        const store = tx.objectStore(STORE);
        then(
          store.get(scope) as IDBRequest<StoredRecord | undefined>,
          (existing) => {
            if (closed || !isDirectoryRecord(existing)) return done(undefined);
            const kept = existing.channels.filter(
              (entry) => Array.isArray(entry) && !drop.has(entry[0]),
            );
            if (kept.length === existing.channels.length)
              return done(undefined);
            const clearedAt = validClearedAt(existing, now);
            const updated = {
              ...existing,
              channels: kept,
              ...(clearedAt !== undefined ? { clearedAt } : {}),
            };
            const bytes = byteSize(updated);
            if (bytes <= MAX_BYTES) store.put({ ...updated, bytes });
            else clearPreservingFence(store, scope, clearedAt);
            done(undefined);
          },
        );
      });
    },

    async clear(now = Date.now()) {
      if (closed || !db) return;
      const clearedAt =
        Number.isSafeInteger(now) && now >= 0 ? now : Date.now();
      await db.transact<void>("readwrite", STORE, (tx, done) => {
        if (!closed)
          tx.objectStore(STORE).put({
            scope,
            version: 1,
            clearedAt,
            bytes: 0,
          } satisfies ClearedFenceRecord);
        done(undefined);
      });
    },

    async usage() {
      if (closed || !db) return 0;
      const record = await db.transact<StoredRecord | undefined>(
        "readonly",
        STORE,
        (tx, done, then) => then(tx.objectStore(STORE).get(scope), done),
      );
      return record && Number.isSafeInteger(record.bytes) && record.bytes > 0
        ? Math.min(record.bytes, MAX_BYTES)
        : 0;
    },

    close() {
      closed = true;
      db?.close();
    },
  };
}
