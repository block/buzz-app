import type { EventVerifier, PreparedEvent, RelayEvent } from "./events";
import { yieldToHost } from "./yield";
import { freezeArray } from "../../shared/freeze-array.ts";

export const ARTIFACT_INCREMENTAL_LIMITS = Object.freeze({
  version: 1,
  overlapSeconds: 120,
  pageRows: 100,
  currentRows: 100,
  responseBytes: 8_388_608,
  permanentChannelsOnly: true,
  checkpointLifetimeSeconds: 2_592_000,
});
export type ArtifactIncrementalQuery = Readonly<{
  artifact: "current";
  kinds: readonly [45010];
  "#type": readonly string[];
}>;
export type ArtifactIncrementalChange =
  | Readonly<{ type: "upsert"; artifactId: string; event: RelayEvent }>
  | Readonly<{ type: "remove"; artifactId: string }>
  | Readonly<{ type: "removeChannel"; channelId: string }>;
export type ArtifactIncrementalPage = Readonly<{
  startedAt: string;
  overlapSeconds: 120;
  changes: readonly ArtifactIncrementalChange[];
  nextCursor: string | null;
  checkpoint: string | null;
}>;
export type ArtifactCurrentPage = Readonly<{
  startedAt: string;
  changes: readonly Exclude<
    ArtifactIncrementalChange,
    { type: "removeChannel" }
  >[];
}>;
export type ArtifactIncrementalRequest =
  | Readonly<{
      artifact: "incremental";
      query: ArtifactIncrementalQuery;
      checkpoint?: string;
      cursor?: string;
    }>
  | Readonly<{
      artifact: "incremental";
      action: "current";
      query: ArtifactIncrementalQuery;
      artifactIds: readonly string[];
    }>;
export type ArtifactIncrementalReader = {
  delta(
    query: ArtifactIncrementalQuery,
    position: { checkpoint?: string; cursor?: string },
    signal: AbortSignal,
  ): Promise<ArtifactIncrementalPage>;
  current(
    query: ArtifactIncrementalQuery,
    artifactIds: readonly string[],
    signal: AbortSignal,
  ): Promise<ArtifactCurrentPage>;
};
type ErrorCode =
  | "incremental_invalid"
  | "incremental_limit"
  | "incremental_reset"
  | "incremental_unsupported_scope"
  | "incremental_unavailable";
type ResetReason = "policy_changed" | "checkpoint_expired";
export class ArtifactIncrementalError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly reason?: ResetReason,
    readonly status?: number,
  ) {
    super(message);
  }
}
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const uuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value) &&
  value !== "00000000-0000-0000-0000-000000000000";
const token = (value: unknown): value is string =>
  typeof value === "string" && /^[\x21-\x7e]{1,4096}$/.test(value);
const invalid = () =>
  new ArtifactIncrementalError(
    "incremental_invalid",
    "Invalid artifact sync response",
  );

export function artifactIncrementalFailure(value: unknown) {
  if (
    !object(value) ||
    ![
      "incremental_invalid",
      "incremental_limit",
      "incremental_reset",
      "incremental_unsupported_scope",
      "incremental_unavailable",
    ].includes(String(value.code)) ||
    (value.reason !== undefined &&
      value.reason !== "policy_changed" &&
      value.reason !== "checkpoint_expired")
  )
    return;
  return {
    error: "Artifact sync request fails",
    code: value.code as ErrorCode,
    ...(value.reason ? { reason: value.reason as ResetReason } : {}),
  };
}
export function artifactIncrementalCapability(info: unknown): boolean {
  if (
    !object(info) ||
    !object(info.artifacts) ||
    !object(info.artifacts.incremental)
  )
    return false;
  const sync = info.artifacts.incremental;
  return Object.entries(ARTIFACT_INCREMENTAL_LIMITS).every(
    ([key, value]) => sync[key] === value,
  );
}
function queryType(query: ArtifactIncrementalQuery): string {
  if (
    !object(query) ||
    Object.keys(query).length !== 3 ||
    query.artifact !== "current" ||
    !Array.isArray(query.kinds) ||
    query.kinds.length !== 1 ||
    query.kinds[0] !== 45010 ||
    !Array.isArray(query["#type"]) ||
    query["#type"].length !== 1 ||
    typeof query["#type"][0] !== "string" ||
    !query["#type"][0].length
  )
    throw invalid();
  return query["#type"][0];
}
function timestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (!parts) return false;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const days = [
    31,
    year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= (days[month - 1] ?? 0) &&
    Number(parts[4]) < 24 &&
    Number(parts[5]) < 60 &&
    Number(parts[6]) < 60 &&
    Number(parts[7] ?? 0) < 24 &&
    Number(parts[8] ?? 0) < 60
  );
}
async function responseValue(response: Response, signal: AbortSignal) {
  if (!response.body) {
    signal.throwIfAborted();
    throw invalid();
  }
  const reader = response.body.getReader();
  const abort = () => {
    void reader.cancel(signal.reason).catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) {
        text += decoder.decode();
        break;
      }
      bytes += value.byteLength;
      if (bytes > ARTIFACT_INCREMENTAL_LIMITS.responseBytes)
        throw new ArtifactIncrementalError(
          "incremental_limit",
          "Artifact sync response exceeds capacity",
        );
      text += decoder.decode(value, { stream: true });
    }
    signal.throwIfAborted();
    const raw: unknown = JSON.parse(text);
    if (!response.ok) {
      const failure = artifactIncrementalFailure(raw);
      throw failure
        ? new ArtifactIncrementalError(
            failure.code,
            failure.error,
            failure.reason,
            response.status,
          )
        : new ArtifactIncrementalError(
            "incremental_unavailable",
            "Artifact sync request fails",
          );
    }
    return raw;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ArtifactIncrementalError) throw error;
    throw invalid();
  } finally {
    signal.removeEventListener("abort", abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** What a page must match: the queried type and, for a current read, the requested IDs. */
type PageScope = Readonly<{ type: string; ids?: ReadonlySet<string> }>;
type PreparedChange =
  | Exclude<ArtifactIncrementalChange, { type: "upsert" }>
  | Readonly<{ type: "upsert"; artifactId: string; event: PreparedEvent }>;

const REVISION_OPS = new Set(["create", "update", "move", "restore"]);

/** The value of a tag that the event has exactly once, with exactly one value. */
function singleTag(event: PreparedEvent, name: string) {
  const tags = event.tags.filter(([key]) => key === name);
  return tags.length === 1 && tags[0]?.length === 2 ? tags[0][1] : undefined;
}

function isArtifactRevision(
  event: PreparedEvent,
  artifactId: string,
  type: string,
) {
  const expected: Readonly<Record<string, string>> = {
    d: artifactId,
    type,
    ar: "1",
  };
  const tagsMatch = Object.entries(expected).every(
    ([name, value]) => singleTag(event, name) === value,
  );
  const knownOp = REVISION_OPS.has(singleTag(event, "op") ?? "");
  return (
    event.kind === 45010 && uuid(singleTag(event, "h")) && tagsMatch && knownOp
  );
}

/** A remove row in scope, or undefined for any other row. */
function removalChange(
  change: Record<string, unknown>,
  scope: PageScope,
): PreparedChange | undefined {
  if (change.type === "removeChannel" && uuid(change.channelId))
    return Object.freeze({ type: change.type, channelId: change.channelId });
  if (change.type !== "remove" || typeof change.artifactId !== "string")
    return undefined;
  const inScope = scope.ids
    ? scope.ids.has(change.artifactId)
    : uuid(change.artifactId);
  return inScope
    ? Object.freeze({ type: change.type, artifactId: change.artifactId })
    : undefined;
}

function upsertChange(
  change: Record<string, unknown>,
  scope: PageScope,
  verify: EventVerifier,
): PreparedChange {
  if (change.type !== "upsert" || !uuid(change.artifactId)) throw invalid();
  let event: PreparedEvent;
  try {
    event = verify.prepare(change.event);
  } catch {
    throw invalid();
  }
  if (!isArtifactRevision(event, change.artifactId, scope.type))
    throw invalid();
  return Object.freeze({
    type: change.type,
    artifactId: change.artifactId,
    event,
  });
}

function preparedChange(
  change: unknown,
  scope: PageScope,
  verify: EventVerifier,
): PreparedChange {
  if (!object(change)) throw invalid();
  return removalChange(change, scope) ?? upsertChange(change, scope, verify);
}

/** Checks the page's signatures in one host call, off the page's main thread. */
async function settledChanges(
  rows: readonly PreparedChange[],
  signal: AbortSignal,
  verify: EventVerifier,
): Promise<readonly ArtifactIncrementalChange[]> {
  const prepared = rows.flatMap((row) =>
    row.type === "upsert" ? [row.event] : [],
  );
  let proven: readonly (RelayEvent | undefined)[];
  try {
    proven = await verify.settle(prepared, signal);
  } catch {
    signal.throwIfAborted();
    throw new ArtifactIncrementalError(
      "incremental_unavailable",
      "Artifact signature check fails",
    );
  }
  signal.throwIfAborted();
  let next = 0;
  return freezeArray(
    rows.map((row): ArtifactIncrementalChange => {
      if (row.type !== "upsert") return row;
      const event = proven[next++];
      if (!event) throw invalid();
      return Object.freeze({ ...row, event });
    }),
  );
}

async function changes(
  raw: unknown,
  scope: PageScope,
  signal: AbortSignal,
  verify: EventVerifier,
): Promise<readonly ArtifactIncrementalChange[]> {
  if (!Array.isArray(raw) || raw.length > ARTIFACT_INCREMENTAL_LIMITS.pageRows)
    throw invalid();
  const rows: PreparedChange[] = [];
  for (const change of raw) {
    signal.throwIfAborted();
    rows.push(preparedChange(change, scope, verify));
    if (rows.length % 12 === 0) await yieldToHost();
  }
  signal.throwIfAborted();
  return settledChanges(rows, signal, verify);
}

/** Sync covers permanent channels only. The authenticated transport owns POST requests. */
export function createArtifactIncrementalReader(
  request: (
    filter: ArtifactIncrementalRequest,
    signal: AbortSignal,
  ) => Promise<Response>,
  verify: EventVerifier,
): ArtifactIncrementalReader {
  const send = async (
    filter: ArtifactIncrementalRequest,
    signal: AbortSignal,
  ) => {
    signal.throwIfAborted();
    let response: Response;
    try {
      response = await request(filter, signal);
    } catch {
      signal.throwIfAborted();
      throw new ArtifactIncrementalError(
        "incremental_unavailable",
        "Artifact sync request fails",
      );
    }
    const raw = await responseValue(response, signal);
    if (!object(raw) || raw.version !== 1 || !timestamp(raw.startedAt))
      throw invalid();
    return raw;
  };
  return {
    async delta(query, position, signal) {
      const type = queryType(query);
      if (
        (position.checkpoint !== undefined && position.cursor !== undefined) ||
        (position.checkpoint !== undefined && !token(position.checkpoint)) ||
        (position.cursor !== undefined && !token(position.cursor))
      )
        throw invalid();
      const raw = await send(
        {
          artifact: "incremental",
          query,
          ...(position.checkpoint !== undefined
            ? { checkpoint: position.checkpoint }
            : {}),
          ...(position.cursor !== undefined ? { cursor: position.cursor } : {}),
        },
        signal,
      );
      if (
        raw.overlapSeconds !== 120 ||
        (raw.nextCursor !== null && !token(raw.nextCursor)) ||
        (raw.nextCursor === null
          ? !token(raw.checkpoint)
          : raw.checkpoint !== null)
      )
        throw invalid();
      return Object.freeze({
        startedAt: raw.startedAt as string,
        overlapSeconds: 120,
        changes: await changes(raw.changes, { type }, signal, verify),
        nextCursor: raw.nextCursor as string | null,
        checkpoint: raw.checkpoint as string | null,
      });
    },
    async current(query, artifactIds, signal) {
      const type = queryType(query);
      if (
        !Array.isArray(artifactIds) ||
        !artifactIds.length ||
        artifactIds.length > ARTIFACT_INCREMENTAL_LIMITS.currentRows ||
        artifactIds.some(
          (id) =>
            typeof id !== "string" ||
            !id.length ||
            new TextEncoder().encode(id).byteLength > 256,
        ) ||
        new Set(artifactIds).size !== artifactIds.length
      )
        throw invalid();
      const raw = await send(
        { artifact: "incremental", action: "current", query, artifactIds },
        signal,
      );
      const rows = await changes(
        raw.changes,
        { type, ids: new Set(artifactIds) },
        signal,
        verify,
      );
      const wanted = new Set(artifactIds);
      for (const row of rows) {
        if (row.type === "removeChannel" || !wanted.delete(row.artifactId))
          throw invalid();
      }
      if (wanted.size) throw invalid();
      return Object.freeze({
        startedAt: raw.startedAt as string,
        changes: rows as ArtifactCurrentPage["changes"],
      });
    },
  };
}
