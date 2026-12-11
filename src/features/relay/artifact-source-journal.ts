import type {
  RevisionCoordinate,
  RevisionGuard,
} from "./artifact-source-revisions";

export type SavedSourceRevision = Readonly<{
  coordinate: RevisionCoordinate;
  guard: RevisionGuard;
  intent: string;
  wire: string | null;
}>;

export type ArtifactSourceJournal = Readonly<{
  save(
    scope: string,
    revision: SavedSourceRevision,
  ): Promise<RevisionCoordinate>;
  read(
    scope: string,
    revision: string,
  ): Promise<SavedSourceRevision | undefined>;
  confirm(scope: string, revision: string): Promise<void>;
}>;

type Entry = SavedSourceRevision & {
  partition: string;
  scope: string;
  confirmedAt?: number;
};

const STORE = "revisions";
const MAX_ENTRIES = 256;

function openJournal() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("buzz-artifact-source-revisions", 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, {
        keyPath: ["partition", "scope", "coordinate.revision"],
      });
      store.createIndex("intent", ["partition", "scope", "intent"], {
        unique: true,
      });
      store.createIndex("partition", "partition");
      store.createIndex("confirmed", ["partition", "confirmedAt"]);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore, result: (value: T) => void) => void,
) {
  const db = await openJournal();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode, { durability: "strict" });
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () =>
        reject(tx.error ?? new Error("Artifact source journal aborted"));
      work(tx.objectStore(STORE), (value) => {
        result = value;
      });
    });
  } finally {
    db.close();
  }
}

function insert(
  store: IDBObjectStore,
  entry: Entry,
  done: (value: RevisionCoordinate | undefined) => void,
) {
  const add = () => {
    store.add(entry);
    done(entry.coordinate);
  };
  const count = store.index("partition").count(entry.partition);
  count.onsuccess = () => {
    if (count.result < MAX_ENTRIES) return add();
    // Preserve pending signed revisions. Only confirmed receipts can make room.
    const oldest = store
      .index("confirmed")
      .openCursor(
        IDBKeyRange.bound([entry.partition, 0], [entry.partition, Infinity]),
      );
    oldest.onsuccess = () => {
      const cursor = oldest.result;
      if (!cursor) return;
      cursor.delete();
      add();
    };
  };
}

/** A device journal for explicit recovery. Nothing delivers from it on startup. */
export function artifactSourceJournal(
  partition: string,
): ArtifactSourceJournal {
  return {
    async save(scope, revision) {
      const coordinate = await transact<RevisionCoordinate | undefined>(
        "readwrite",
        (store, done) => {
          const same = store
            .index("intent")
            .get([partition, scope, revision.intent]);
          same.onsuccess = () => {
            const existing: Entry | undefined = same.result;
            if (existing) return done(existing.coordinate);
            insert(store, { ...revision, partition, scope }, done);
          };
        },
      );
      if (!coordinate)
        throw new Error("The artifact source revision journal is full");
      return coordinate;
    },
    read(scope, revision) {
      return transact("readonly", (store, done) => {
        const request = store.get([partition, scope, revision]);
        request.onsuccess = () => done(request.result);
      });
    },
    confirm(scope, revision) {
      return transact("readwrite", (store) => {
        const request = store.get([partition, scope, revision]);
        request.onsuccess = () => {
          const entry: Entry | undefined = request.result;
          if (entry?.wire)
            store.put({ ...entry, wire: null, confirmedAt: Date.now() });
        };
      });
    },
  };
}

export async function purgeArtifactSourceJournal(partition: string) {
  if (typeof indexedDB === "undefined") return;
  await transact<void>("readwrite", (store) => {
    const keys = store.index("partition").getAllKeys(partition);
    keys.onsuccess = () => {
      for (const key of keys.result) store.delete(key);
    };
  });
}
