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
  value.isWellFormed() &&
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

export function artifactSourceLimits(info: Record<string, unknown>) {
  const source = record(info.artifacts) ? info.artifacts.source : undefined;
  if (
    !record(source) ||
    source.version !== 1 ||
    source.command_kind !== ARTIFACT_SOURCE_KIND ||
    !bounded(source.max_inventory, MAX_ROWS) ||
    !bounded(source.max_inventory_row_bytes, MAX_ROW_BYTES) ||
    !bounded(source.proof_seconds, MAX_PROOF_SECONDS)
  )
    return;
  return {
    rows: source.max_inventory,
    rowBytes: source.max_inventory_row_bytes,
    proofSeconds: source.proof_seconds,
  };
}

function invalid() {
  return new Error("Invalid artifact source response");
}

/** Cap the full envelope before JSON allocation, including the terminal proof. */
export async function readSourceResponse(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<unknown> {
  if (!response.ok || !response.body)
    throw new Error("Artifact source query unavailable");
  const reader = response.body.getReader();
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

function readBinding(raw: unknown): ArtifactSourceBinding | undefined {
  if (!record(raw)) return;
  const { resource, source, worker, channel, root, archived } = raw;
  if (
    !sourceHash(resource) ||
    !sourcePayload(source) ||
    !sourceHash(worker) ||
    !sourceUuid(channel) ||
    (root !== null && !sourceHash(root)) ||
    typeof archived !== "boolean"
  )
    return;
  return { resource, source, worker, channel, root, archived };
}

function readRows(raw: unknown, limits: ArtifactSourceLimits) {
  if (!Array.isArray(raw) || raw.length > limits.rows) throw invalid();
  const rows: ArtifactSourceRow[] = [];
  const artifacts = new Set<string>();
  let bytes = 0;
  for (const value of raw) {
    const binding = readBinding(value);
    if (!binding || !record(value)) throw invalid();
    const { artifact, home, revision } = value;
    if (
      !sourceUuid(artifact) ||
      !sourceUuid(home) ||
      !sourceHash(revision) ||
      artifacts.has(artifact)
    )
      throw invalid();
    bytes += encoder.encode(JSON.stringify(value)).byteLength;
    if (bytes > limits.rowBytes) throw invalid();
    artifacts.add(artifact);
    rows.push(Object.freeze({ ...binding, artifact, home, revision }));
  }
  return Object.freeze(rows);
}

function readProof(raw: unknown, expected: SourceCoordinate & SourcePrincipal) {
  if (
    !record(raw) ||
    encoder.encode(JSON.stringify(raw)).byteLength > MAX_PROOF_BYTES
  )
    throw invalid();
  const event = eventDto(raw);
  if (
    event.pubkey !== expected.relayAuthor ||
    event.kind !== ARTIFACT_SOURCE_KIND ||
    event.tags.length !== 0
  )
    throw invalid();
  const data: unknown = JSON.parse(event.content);
  if (
    !record(data) ||
    data.community !== expected.community ||
    data.owner !== expected.viewer ||
    data.channel !== expected.channel ||
    data.scope !== expected.scope ||
    !natural(data.generation) ||
    !natural(data.started_at)
  )
    throw invalid();
  return { event, startedAt: data.started_at };
}

export async function readSourceInventory(
  response: Response,
  expected: SourceCoordinate & SourcePrincipal,
  limits: ArtifactSourceLimits,
  signal: AbortSignal,
) {
  const raw = await readSourceResponse(
    response,
    limits.rowBytes + limits.rows + MAX_PROOF_BYTES + 256,
    signal,
  );
  if (!record(raw)) throw invalid();
  const { coverage, generation, proof } = raw;
  const rows = readRows(raw.rows, limits);
  if (coverage === "incomplete" && proof === undefined) {
    if (generation !== undefined && !natural(generation)) throw invalid();
    return { rows, generation };
  }
  if (coverage !== "complete" || !natural(generation)) throw invalid();
  // The envelope generation is the coverage CAS. The proof signs the snapshot generation.
  return { rows, generation, proof: readProof(proof, expected) };
}

export async function readSourceOperation(
  response: Response,
  signal: AbortSignal,
) {
  const raw = await readSourceResponse(response, 256, signal);
  if (!record(raw)) throw invalid();
  if (raw.operation === null) return null;
  if (!record(raw.operation)) throw invalid();
  const { held, mode, admitted } = raw.operation;
  if (
    typeof held !== "boolean" ||
    !sourceMode(mode) ||
    typeof admitted !== "boolean" ||
    (mode === "sweep" && admitted)
  )
    throw invalid();
  return Object.freeze({ held, mode, admitted });
}

export function sourceTag(event: EventTemplate, name: string) {
  const tags = event.tags.filter(([key]) => key === name);
  return tags.length === 1 && tags[0]?.length === 2 ? tags[0][1] : undefined;
}

export function sourceRevision(
  revision: EventTemplate,
  declaration: (ArtifactSourceBinding & { dispatch?: string }) | "unbound",
  artifactType: string,
) {
  const tag = (name: string) => sourceTag(revision, name);
  const home = tag("h");
  const artifact = tag("d");
  if (
    revision.kind !== ARTIFACT_KIND ||
    tag("ar") !== "1" ||
    tag("type") !== artifactType ||
    !sourceUuid(home) ||
    !sourceUuid(artifact) ||
    revision.tags.some(([key]) =>
      ["ar-source", "auth", "ms", "client-id"].includes(key ?? ""),
    )
  )
    throw new Error("Invalid artifact source revision");
  if (declaration === "unbound")
    return { home, artifact, binding: declaration };
  const binding = readBinding(declaration);
  const dispatch = declaration.dispatch;
  if (!binding || (dispatch !== undefined && !sourceUuid(dispatch)))
    throw new Error("Invalid artifact source declaration");
  return { home, artifact, binding: { ...binding, dispatch } };
}
