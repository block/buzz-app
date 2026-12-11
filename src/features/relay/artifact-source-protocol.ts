import type { EventTemplate } from "nostr-tools";
import { ARTIFACT_KIND } from "../agents/agent-config-artifacts";
import { eventDto, type RelayEvent } from "./events";
import { record } from "./read-state-model";

export const ARTIFACT_SOURCE_KIND = 45012;
const MAX_ROWS = 10_000;
const MAX_ROW_BYTES = 4 * 1024 * 1024;
const MAX_PROOF_SECONDS = 45;
const MAX_PROOF_BYTES = 4_096;
const encoder = new TextEncoder();
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const sourceUuid = (value: unknown): value is string =>
  typeof value === "string" &&
  uuidPattern.test(value) &&
  value !== "00000000-0000-0000-0000-000000000000";
export const sourceHash = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const sourcePayload = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 1_024 &&
  !/[\uD800-\uDFFF]/u.test(value) &&
  !value.includes("\0") &&
  encoder.encode(value).byteLength <= 1_024;
const natural = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const bounded = (value: unknown, max: number): value is number =>
  natural(value) && value > 0 && value <= max;

export type ArtifactSourceMode = "dispatch" | "sweep";
export const sourceMode = (value: unknown): value is ArtifactSourceMode =>
  value === "dispatch" || value === "sweep";
export type ArtifactSourceOperation = Readonly<{
  held: boolean;
  mode: ArtifactSourceMode;
  admitted: boolean;
}>;
export type ArtifactSourceBinding = Readonly<{
  resource: string;
  source: string;
  worker: string;
  channel: string;
  root: string | null;
  archived: boolean;
}>;
export type ArtifactSourceRow = ArtifactSourceBinding &
  Readonly<{ artifact: string; revision: string; home: string }>;
export type ArtifactSourceLimits = Readonly<{
  rows: number;
  rowBytes: number;
  proofSeconds: number;
}>;
export type SourceCoordinate = Readonly<{ channel: string; scope: string }>;
export type SourcePrincipal = Readonly<{
  community: string;
  viewer: string;
  relayAuthor: string;
}>;
export type SourceCommand =
  | {
      action: "reserve";
      scope: string;
      operation: string;
      resource: string;
      mode: ArtifactSourceMode;
      proof?: RelayEvent;
    }
  | { action: "release"; scope: string; operation: string };

function invalid() {
  return new Error("Invalid artifact source response");
}

function required<T>(valid: (value: unknown) => value is T, value: unknown): T {
  if (!valid(value)) throw invalid();
  return value;
}

const boolean = (value: unknown): value is boolean =>
  typeof value === "boolean";

export function artifactSourceLimits(info: Record<string, unknown>) {
  if (!record(info.artifacts)) return;
  const source = info.artifacts.source;
  if (!record(source)) return;
  if (source.version !== 1 || source.command_kind !== ARTIFACT_SOURCE_KIND)
    return;
  const { max_inventory, max_inventory_row_bytes, proof_seconds } = source;
  if (!bounded(max_inventory, MAX_ROWS)) return;
  if (!bounded(max_inventory_row_bytes, MAX_ROW_BYTES)) return;
  if (!bounded(proof_seconds, MAX_PROOF_SECONDS)) return;
  return {
    rows: max_inventory,
    rowBytes: max_inventory_row_bytes,
    proofSeconds: proof_seconds,
  };
}

/** Cap the full envelope before JSON allocation, including the terminal proof. */
async function readSourceResponse(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<unknown> {
  const reader = sourceBody(response).getReader();
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw invalid();
      chunks.push(decoder.decode(value, { stream: true }));
    }
    signal.throwIfAborted();
    chunks.push(decoder.decode());
    return JSON.parse(chunks.join(""));
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

function sourceBody(response: Response) {
  if (!response.ok || !response.body)
    throw new Error("Artifact source query unavailable");
  return response.body;
}

function readBinding(raw: Record<string, unknown>): ArtifactSourceBinding {
  return {
    resource: required(sourceHash, raw.resource),
    source: required(sourcePayload, raw.source),
    worker: required(sourceHash, raw.worker),
    channel: required(sourceUuid, raw.channel),
    root: raw.root === null ? null : required(sourceHash, raw.root),
    archived: required(boolean, raw.archived),
  };
}

function readRow(value: unknown): ArtifactSourceRow {
  const raw = required(record, value);
  return Object.freeze({
    ...readBinding(raw),
    artifact: required(sourceUuid, raw.artifact),
    home: required(sourceUuid, raw.home),
    revision: required(sourceHash, raw.revision),
  });
}

function readRows(raw: unknown, limits: ArtifactSourceLimits) {
  if (!Array.isArray(raw) || raw.length > limits.rows) throw invalid();
  const rows = raw.map(readRow);
  const bytes = encoder.encode(JSON.stringify(raw)).byteLength;
  if (bytes > limits.rowBytes + rows.length + 2) throw invalid();
  if (new Set(rows.map(({ artifact }) => artifact)).size !== rows.length)
    throw invalid();
  return Object.freeze(rows);
}

function readProof(raw: unknown, expected: SourceCoordinate & SourcePrincipal) {
  required(record, raw);
  if (encoder.encode(JSON.stringify(raw)).byteLength > MAX_PROOF_BYTES)
    throw invalid();
  const event = eventDto(raw);
  if (
    event.pubkey !== expected.relayAuthor ||
    event.kind !== ARTIFACT_SOURCE_KIND
  )
    throw invalid();
  if (event.tags.length !== 0) throw invalid();

  return { event, ...proofDetails(event.content, expected) };
}

function proofDetails(
  content: string,
  expected: SourceCoordinate & SourcePrincipal,
) {
  const data = required(record, JSON.parse(content));
  const coordinates = {
    community: expected.community,
    owner: expected.viewer,
    channel: expected.channel,
    scope: expected.scope,
  };
  if (Object.entries(coordinates).some(([key, value]) => data[key] !== value))
    throw invalid();
  return {
    generation: required(natural, data.generation),
    startedAt: required(natural, data.started_at),
  };
}

export async function readSourceInventory(
  response: Response,
  expected: SourceCoordinate & SourcePrincipal,
  limits: ArtifactSourceLimits,
  signal: AbortSignal,
) {
  const raw = required(
    record,
    await readSourceResponse(
      response,
      limits.rowBytes + limits.rows + MAX_PROOF_BYTES + 256,
      signal,
    ),
  );
  const rows = readRows(raw.rows, limits);
  if (raw.coverage === "incomplete" && raw.proof === undefined)
    return {
      rows,
      generation:
        raw.generation === undefined
          ? undefined
          : required(natural, raw.generation),
    };
  if (raw.coverage !== "complete") throw invalid();
  // The envelope generation is the coverage CAS. The proof signs the snapshot generation.
  return {
    rows,
    generation: required(natural, raw.generation),
    proof: readProof(raw.proof, expected),
  };
}

export async function readSourceOperation(
  response: Response,
  signal: AbortSignal,
) {
  const { operation } = required(
    record,
    await readSourceResponse(response, 256, signal),
  );
  if (operation === null) return null;
  const value = required(record, operation);
  const held = required(boolean, value.held);
  const mode = required(sourceMode, value.mode);
  const admitted = required(boolean, value.admitted);
  if (mode === "sweep" && admitted) throw invalid();
  return Object.freeze({ held, mode, admitted });
}

export function sourceTag(event: EventTemplate, name: string) {
  const tags = event.tags.filter(([key]) => key === name);
  return tags.length === 1 && tags[0]?.length === 2 ? tags[0][1] : undefined;
}

const hostTags = new Set(["ar-source", "auth", "ms", "client-id"]);
export function sourceRevision(
  revision: EventTemplate,
  declaration: (ArtifactSourceBinding & { dispatch?: string }) | "unbound",
  artifactType: string,
) {
  const tag = (name: string) => sourceTag(revision, name);
  if (revision.kind !== ARTIFACT_KIND || tag("ar") !== "1")
    throw new Error("Invalid artifact source revision");
  if (
    tag("type") !== artifactType ||
    revision.tags.some(([key]) => hostTags.has(key ?? ""))
  )
    throw new Error("Invalid artifact source revision");
  const home = required(sourceUuid, tag("h"));
  const artifact = required(sourceUuid, tag("d"));
  const binding =
    declaration === "unbound" ? declaration : guardedBinding(declaration);
  return { home, artifact, binding };
}

function guardedBinding(
  declaration: ArtifactSourceBinding & { dispatch?: string },
): ArtifactSourceBinding & { dispatch?: string } {
  const binding = readBinding(required(record, declaration));
  if (declaration.dispatch === undefined) return binding;
  return { ...binding, dispatch: required(sourceUuid, declaration.dispatch) };
}
