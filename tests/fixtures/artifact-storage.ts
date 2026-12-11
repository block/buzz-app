import { createArtifactStore } from "../../src/features/artifact-storage/store";
import type {
  ArtifactCollectionDefinition,
  HostArtifactCollection,
} from "../../src/features/artifact-storage/types";
import { reconcileArtifactDelta } from "../../src/features/relay/artifact-reconcile";
const stores: ReturnType<typeof createArtifactStore>[] = [];
const definition: ArtifactCollectionDefinition = {
  name: "tasks",
  type: "test.task",
  version: 1,
  project({ record, preference }) {
    const data = record.current
      ? JSON.parse(record.current.content)
      : record.local;
    const prefs = preference as
      | { archived?: boolean; pinned?: boolean }
      | undefined;
    const value = prefs?.archived ?? data?.archived ?? false;
    return [
      { index: "archive", value: String(value), order: record.id },
      { index: "pin", value: String(prefs?.pinned ?? false), order: record.id },
    ];
  },
};
// Version 2 changes every index value of the version 1 projection.
const prefixed: Partial<ArtifactCollectionDefinition> = {
  version: 2,
  project: (entry) =>
    definition.project(entry).map((index) => ({
      ...index,
      value: `${index.index[0]}:${index.value}`,
    })),
};
type SavedRow = Record<string, unknown>;
/** Rows as persisted, read past the collection API. */
function savedRows(store: string, name: string) {
  const prefix = ["relay:viewer", JSON.stringify(["test", name])];
  return new Promise<SavedRow[]>((resolve, reject) => {
    const opening = indexedDB.open("buzz-artifacts-v1");
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const rows = db
        .transaction(store)
        .objectStore(store)
        .getAll(IDBKeyRange.bound(prefix, [...prefix, []]));
      rows.onsuccess = () => resolve(rows.result);
      rows.onerror = () => reject(rows.error);
      db.close();
    };
  });
}
const api = {
  reconcile: reconcileArtifactDelta,
  prefixed,
  seed: (collection: HostArtifactCollection, count: number) =>
    collection.importBatch({
      records: Array.from({ length: count }, (_, i) => ({
        id: `task-${String(i).padStart(5, "0")}`,
        local: { archived: i % 3 === 0 },
      })),
    }),
  async entries(name: string) {
    return (await savedRows("entries", name)).map((row) => [
      row.index,
      row.value,
      row.order,
      row.id,
    ]);
  },
  async schema(name: string) {
    const saved = await savedRows("metadata", name);
    const { scope, collection, ...schema } =
      saved.find((row) => row.key === "schema") ?? {};
    return schema;
  },
  open(
    viewer = "viewer",
    relay = "relay",
    owner = "test",
    overrides: Partial<ArtifactCollectionDefinition> = {},
  ) {
    const store = createArtifactStore(viewer, relay);
    stores.push(store);
    return store.collection(owner, { ...definition, ...overrides });
  },
  close() {
    for (const store of stores) store.close();
  },
};
declare global {
  interface Window {
    artifactTest: typeof api;
    collection: HostArtifactCollection;
    change: Promise<unknown>;
  }
}
window.artifactTest = api;
