import type {
  HostArtifactCollection,
  ReceivedArtifact,
} from "../artifact-storage/types";
import type { RelayEvent } from "./events";
import {
  ARTIFACT_INCREMENTAL_LIMITS,
  ArtifactIncrementalError,
  type ArtifactIncrementalChange,
  type ArtifactIncrementalReader,
} from "./artifact-incremental-reader";
import type { ArtifactRefresh } from "../artifact-storage/types";

export function receivedArtifact(
  event: RelayEvent,
  type: string,
): ReceivedArtifact {
  const one = (name: string) => {
    const tags = event.tags.filter(([key]) => key === name);
    if (tags.length !== 1 || tags[0]?.length !== 2)
      throw new Error("Invalid artifact envelope");
    return tags[0][1] as string;
  };
  const id = one("d");
  const channelId = one("h");
  const op = one("op");
  const previous = event.tags.filter(([key]) => key === "prev");
  if (
    event.kind !== 45010 ||
    one("ar") !== "1" ||
    one("type") !== type ||
    !["create", "update", "move", "delete", "restore"].includes(op) ||
    (op === "create"
      ? previous.length !== 0
      : previous.length !== 1 ||
        previous[0]?.length !== 2 ||
        !/^[0-9a-f]{64}$/.test(previous[0]?.[1] ?? ""))
  )
    throw new Error("Invalid artifact envelope");
  return {
    id,
    channelId,
    type,
    revision: {
      id: event.id,
      content: event.content,
      event,
    },
  };
}

/** Waits before a pass sends its cursor again after a transient refusal. */
const RESUME_DELAYS_MS = [1_000, 4_000];
function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}
const queryFor = (type: string) => ({
  artifact: "current" as const,
  kinds: [45010] as const,
  "#type": [type],
});
const sourceFor = (type: string) => JSON.stringify(queryFor(type));
function savedCheckpoint(value: string | null): string | undefined {
  if (!value) return;
  try {
    const saved = JSON.parse(value);
    if (
      saved?.protocol === "incremental-v1" &&
      typeof saved.checkpoint === "string"
    )
      return saved.checkpoint;
  } catch {}
}
async function applyChanges(
  collection: HostArtifactCollection,
  refresh: ArtifactRefresh,
  changes: readonly ArtifactIncrementalChange[],
  type: string,
  signal: AbortSignal,
  seen?: Set<string>,
) {
  let records: ReceivedArtifact[] = [];
  let availability: NonNullable<
    Parameters<HostArtifactCollection["applyBatch"]>[0]["availability"]
  >[number][] = [];
  async function flush() {
    if (!records.length && !availability.length) return;
    await collection.applyBatch(
      { source: refresh.source, refresh, records, availability },
      signal,
    );
    records = [];
    availability = [];
  }
  async function remove(id: string, channelId?: string) {
    const saved = await collection.get(id);
    signal.throwIfAborted();
    if (
      !saved ||
      (channelId !== undefined && saved.record.channelId !== channelId)
    )
      return;
    availability.push({
      id,
      expectedRevision: saved.record.current?.id ?? null,
      value: { state: "unavailable" },
    });
  }
  const pending = new Set<string>();
  for (const change of changes) {
    signal.throwIfAborted();
    if (change.type !== "removeChannel" && pending.has(change.artifactId)) {
      await flush();
      pending.clear();
    }
    if (change.type !== "removeChannel") pending.add(change.artifactId);
    if (change.type === "upsert") {
      const record = receivedArtifact(change.event, type);
      seen?.add(record.id);
      records.push(record);
      availability.push({
        id: record.id,
        expectedRevision: record.revision.id,
        value: { state: "available" },
      });
    } else if (change.type === "remove") {
      seen?.delete(change.artifactId);
      await remove(change.artifactId);
    } else {
      await flush();
      pending.clear();
      let after: string | undefined;
      do {
        const page = await collection.knownIds({
          channelId: change.channelId,
          ...(after !== undefined ? { after } : {}),
          limit: 100,
        });
        signal.throwIfAborted();
        for (const id of page.ids) await remove(id, change.channelId);
        await flush();
        after = page.next;
      } while (after !== undefined);
    }
  }
  await flush();
}
async function currentBatch(
  reader: ArtifactIncrementalReader,
  collection: HostArtifactCollection,
  refresh: ArtifactRefresh,
  type: string,
  ids: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  try {
    const result = await reader.current(queryFor(type), ids, signal);
    signal.throwIfAborted();
    await applyChanges(collection, refresh, result.changes, type, signal);
  } catch (error) {
    if (
      !(error instanceof ArtifactIncrementalError) ||
      error.code !== "incremental_limit" ||
      ids.length === 1
    )
      throw error;
    const middle = Math.ceil(ids.length / 2);
    await currentBatch(
      reader,
      collection,
      refresh,
      type,
      ids.slice(0, middle),
      signal,
    );
    await currentBatch(
      reader,
      collection,
      refresh,
      type,
      ids.slice(middle),
      signal,
    );
  }
}
/** Checks the saved IDs that a full pass did not return. Each row the pass
 * returned was read as current after the pass began, and the new checkpoint
 * covers every later change, so only the others can be gone. */
async function revalidateKnown(
  reader: ArtifactIncrementalReader,
  collection: HostArtifactCollection,
  refresh: ArtifactRefresh,
  type: string,
  signal: AbortSignal,
  seen: ReadonlySet<string>,
) {
  const limit = ARTIFACT_INCREMENTAL_LIMITS.currentRows;
  let unseen: string[] = [];
  const check = async () => {
    await currentBatch(reader, collection, refresh, type, unseen, signal);
    unseen = [];
  };
  let after: string | undefined;
  do {
    const page = await collection.knownIds({
      ...(after !== undefined ? { after } : {}),
      limit,
    });
    signal.throwIfAborted();
    for (const id of page.ids) {
      if (seen.has(id)) continue;
      unseen.push(id);
      if (unseen.length === limit) await check();
    }
    after = page.next;
  } while (after !== undefined);
  if (unseen.length) await check();
}
async function reportFailure(
  collection: HostArtifactCollection,
  refresh: ArtifactRefresh,
  error: unknown,
  signal: AbortSignal,
  requested: boolean,
) {
  const permanent =
    error instanceof ArtifactIncrementalError &&
    [
      "incremental_limit",
      "incremental_invalid",
      "incremental_unsupported_scope",
    ].includes(error.code);
  if (!signal.aborted && (requested || permanent))
    await collection.setRefreshError(
      refresh,
      error instanceof ArtifactIncrementalError &&
        error.code === "incremental_limit"
        ? "The relay limit prevents a refresh of saved data"
        : "Could not refresh saved data",
      signal,
    );
}
export async function reconcileArtifactCurrent(
  reader: ArtifactIncrementalReader,
  collection: HostArtifactCollection,
  type: string,
  ids: readonly string[],
  signal: AbortSignal,
  options: { reportFailure?: boolean } = {},
) {
  const refresh = await collection.beginRefresh(sourceFor(type));
  try {
    for (
      let offset = 0;
      offset < ids.length;
      offset += ARTIFACT_INCREMENTAL_LIMITS.currentRows
    )
      await currentBatch(
        reader,
        collection,
        refresh,
        type,
        ids.slice(offset, offset + ARTIFACT_INCREMENTAL_LIMITS.currentRows),
        signal,
      );
    signal.throwIfAborted();
  } catch (error) {
    await reportFailure(
      collection,
      refresh,
      error,
      signal,
      options.reportFailure === true,
    );
    throw error;
  }
}
/** A full pass that the caller does not admit now; it tries again later. The
 * saved rows stay as they are, and a refused checkpoint is not sent again. */
export class ArtifactFullPassDeferred extends Error {
  constructor() {
    super("Artifact full pass deferred");
  }
}
/** Progress of an unfinished full pass, kept between tries so the next try
 * continues from the last page that committed rather than from the first. */
export type ArtifactFullPass = {
  /** The saved checkpoint the relay refused, which the pass replaces. */
  refused: string | undefined;
  cursor: string | undefined;
  startedAt: string | undefined;
  /** Rows the pass returned, so the known-ID check can skip them. */
  seen: Set<string>;
};
function restart(pass: ArtifactFullPass) {
  pass.cursor = undefined;
  pass.startedAt = undefined;
  pass.seen.clear();
}
export async function reconcileArtifactDelta(
  reader: ArtifactIncrementalReader,
  collection: HostArtifactCollection,
  type: string,
  signal: AbortSignal,
  options: {
    reportFailure?: boolean;
    /** Admits a full pass, after the relay refused a saved checkpoint or
     * with none saved: returns its release, or nothing to defer it. */
    admitFullPass?: (refused: boolean) => (() => void) | undefined;
    pass?: ArtifactFullPass;
  } = {},
) {
  const expected = await collection.checkpoint();
  signal.throwIfAborted();
  const refresh = await collection.beginRefresh(sourceFor(type));
  const pass = options.pass ?? {
    refused: undefined,
    cursor: undefined,
    startedAt: undefined,
    seen: new Set<string>(),
  };
  // A pass continues while no checkpoint replaces the one it started from:
  // none saved, or the refused one, which is not sent again. Any other
  // saved checkpoint starts a new capture.
  const resuming =
    pass.refused !== undefined
      ? pass.refused === expected
      : savedCheckpoint(expected) === undefined;
  if (!resuming) {
    pass.refused = undefined;
    restart(pass);
  }
  let checkpoint = resuming ? undefined : savedCheckpoint(expected);
  let recovery = checkpoint === undefined;
  let release: (() => void) | undefined;
  const admit = (refused: boolean) => {
    if (release || !options.admitFullPass) return;
    release = options.admitFullPass(refused);
    if (!release) throw new ArtifactFullPassDeferred();
  };
  try {
    if (recovery) admit(pass.refused !== undefined);
    let next: string;
    while (true) {
      let cursor = recovery ? pass.cursor : undefined;
      try {
        let startedAt = recovery ? pass.startedAt : undefined;
        const cursors = new Set<string>();
        while (true) {
          const position =
            cursor !== undefined
              ? { cursor }
              : checkpoint !== undefined
                ? { checkpoint }
                : {};
          let page: Awaited<ReturnType<ArtifactIncrementalReader["delta"]>>;
          for (let attempt = 0; ; attempt++) {
            try {
              page = await reader.delta(queryFor(type), position, signal);
              break;
            } catch (error) {
              // A cursor stays valid after a busy relay refuses it, so the
              // pass continues from it rather than from its first page.
              const delay = RESUME_DELAYS_MS[attempt];
              if (
                cursor === undefined ||
                delay === undefined ||
                !(error instanceof ArtifactIncrementalError) ||
                error.code !== "incremental_unavailable"
              )
                throw error;
              await wait(delay, signal);
            }
          }
          signal.throwIfAborted();
          if (startedAt !== undefined && page.startedAt !== startedAt)
            throw new Error("Artifact sync capture changes between pages");
          startedAt = page.startedAt;
          await applyChanges(
            collection,
            refresh,
            page.changes,
            type,
            signal,
            recovery ? pass.seen : undefined,
          );
          if (page.nextCursor === null) {
            if (!page.checkpoint)
              throw new Error("Artifact sync completion has no checkpoint");
            next = page.checkpoint;
            break;
          }
          if (cursors.has(page.nextCursor))
            throw new Error("Artifact sync page cursor repeats");
          cursors.add(page.nextCursor);
          cursor = page.nextCursor;
          if (recovery) {
            pass.cursor = cursor;
            pass.startedAt = startedAt;
          }
        }
        break;
      } catch (error) {
        // The relay refuses a pass's cursor only for good; the next try
        // starts that pass again.
        if (
          recovery &&
          error instanceof ArtifactIncrementalError &&
          ["incremental_reset", "incremental_invalid"].includes(error.code)
        )
          restart(pass);
        if (
          !(error instanceof ArtifactIncrementalError) ||
          (error.code !== "incremental_reset" &&
            !(
              error.code === "incremental_invalid" &&
              error.status === 400 &&
              checkpoint !== undefined &&
              cursor === undefined
            )) ||
          recovery
        )
          throw error;
        // Mark the refused checkpoint before admission: a deferred pass
        // resumes from here and does not send it again.
        checkpoint = undefined;
        recovery = true;
        restart(pass);
        pass.refused = expected ?? undefined;
        admit(true);
      }
    }
    if (recovery)
      await revalidateKnown(
        reader,
        collection,
        refresh,
        type,
        signal,
        pass.seen,
      );
    signal.throwIfAborted();
    await collection.completeRefresh(
      refresh,
      {
        expected,
        next: JSON.stringify({ protocol: "incremental-v1", checkpoint: next }),
      },
      signal,
    );
    pass.refused = undefined;
    restart(pass);
  } catch (error) {
    if (!(error instanceof ArtifactFullPassDeferred))
      await reportFailure(
        collection,
        refresh,
        error,
        signal,
        options.reportFailure === true,
      );
    throw error;
  } finally {
    release?.();
  }
}
