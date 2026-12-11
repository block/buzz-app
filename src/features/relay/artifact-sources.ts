import type { EventTemplate } from "nostr-tools";
import { ARTIFACT_KIND, uuidv5 } from "../agents/agent-config-artifacts";
import { isIssuedOwner } from "../../plugins/provenance";
import {
  type ArtifactSourceBinding,
  type ArtifactSourceLimits,
  type ArtifactSourceMode,
  type ArtifactSourceOperation,
  type ArtifactSourceRow,
  type SourceCommand,
  type SourcePrincipal,
  readSourceInventory,
  readSourceOperation,
  sourceHash,
  sourceMode,
  sourceRevision,
  sourceTag,
  sourceUuid,
} from "./artifact-source-protocol";
import type { RelayEvent } from "./events";
import type { ReadTransport } from "./transport";
import type { RelayData, RelaySnapshot } from "./service";

declare const proofBrand: unique symbol;
/** An in-memory handle for a complete inventory in this activation and scope. */
export type ArtifactSourceProof = { readonly [proofBrand]: true };
export type ArtifactSourceInventory =
  | Readonly<{ coverage: "incomplete"; rows: readonly ArtifactSourceRow[] }>
  | Readonly<{
      coverage: "complete";
      rows: readonly ArtifactSourceRow[];
      proof: ArtifactSourceProof;
    }>;
type BoundRevision = ArtifactSourceBinding & { dispatch?: string };
type Declaration = BoundRevision | "unbound";
type RevisionCoordinate = Readonly<{
  home: string;
  artifact: string;
  revision: string;
}>;
type PreparedRevision = RevisionCoordinate & {
  commit(signal?: AbortSignal): Promise<boolean>;
};
type Reservation = Readonly<{
  operation: string;
  resource: string;
  mode: ArtifactSourceMode;
  proof: ArtifactSourceProof;
}>;
type InventoryOptions = Readonly<{
  signal?: AbortSignal;
  verifyRows?(
    rows: readonly ArtifactSourceRow[],
    signal: AbortSignal,
  ): boolean | Promise<boolean>;
}>;
export type ArtifactSourceScope = Readonly<{
  inventory(options?: InventoryOptions): Promise<ArtifactSourceInventory>;
  /** Observes the relay's state. Reconcile an ambiguous reserve with the exact input. */
  operation(
    id: string,
    signal?: AbortSignal,
  ): Promise<ArtifactSourceOperation | null>;
  reserve(
    input: Reservation,
    signal?: AbortSignal,
  ): Promise<ArtifactSourceOperation>;
  release(
    input: { operation: string; outcome: "confirmed" | "never-started" },
    signal?: AbortSignal,
  ): Promise<void>;
  /** Save the returned coordinate before commit. Reconcile it with currentRevision after restart. */
  prepareRevision(
    input: {
      event: EventTemplate;
      binding: BoundRevision;
      proof: ArtifactSourceProof;
    },
    signal?: AbortSignal,
  ): Promise<PreparedRevision>;
  prepareAdoption(
    input: { event: EventTemplate; binding: ArtifactSourceBinding },
    signal?: AbortSignal,
  ): Promise<PreparedRevision>;
  prepareUnboundRevision(
    event: EventTemplate,
    signal?: AbortSignal,
  ): Promise<PreparedRevision>;
  currentRevision(
    coordinate: RevisionCoordinate,
    signal?: AbortSignal,
  ): Promise<boolean>;
}>;
export type ArtifactSources = Readonly<{
  open(scope: {
    channelId: string;
    artifactType: string;
  }): ArtifactSourceScope | undefined;
}>;
declare module "@deepseek-ai/cordis" {
  interface Context {
    readonly artifactSources?: ArtifactSources;
  }
}

type SourceFilter = {
  artifact: "source";
  "#h": [string];
  scope: string;
  operation?: string;
};
export type ArtifactSourceTransport = Readonly<{
  principal: SourcePrincipal;
  limits: ArtifactSourceLimits;
  query(filter: SourceFilter, signal: AbortSignal): Promise<Response>;
  command(
    channel: string,
    command: SourceCommand,
    signal: AbortSignal,
  ): Promise<void>;
  signRevision(
    event: EventTemplate,
    binding: (Exclude<Declaration, "unbound"> & { scope: string }) | "unbound",
    signal: AbortSignal,
  ): Promise<RelayEvent>;
  publishRevision(event: RelayEvent, signal: AbortSignal): Promise<unknown>;
  readEvents: ReadTransport["query"];
}>;

// The public session never carries the transport, signer or connection signal.
const connections = new WeakMap<
  RelaySnapshot["session"],
  { source: ArtifactSourceTransport; signal: AbortSignal }
>();
export function attachArtifactSourceTransport(
  session: RelaySnapshot["session"],
  source: ArtifactSourceTransport,
  signal: AbortSignal,
) {
  connections.set(session, { source, signal });
}

type Run = <T>(
  signal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
) => Promise<T>;

function selectedConnection(
  relay: RelayData,
  snapshot: RelaySnapshot,
  activation: AbortSignal,
) {
  const connection = connections.get(snapshot.session);
  if (
    snapshot.status !== "ready" ||
    snapshot.cached ||
    !connection ||
    connection.signal.aborted ||
    snapshot.viewer !== connection.source.principal.viewer
  )
    return;
  const run: Run = async (signal, work) => {
    const selected = new AbortController();
    const check = () => {
      if (relay.snapshot() !== snapshot) selected.abort();
    };
    const unsubscribe = relay.subscribe(check);
    const bounded = AbortSignal.any([
      activation,
      connection.signal,
      selected.signal,
      ...(signal ? [signal] : []),
    ]);
    try {
      check();
      bounded.throwIfAborted();
      const result = await work(bounded);
      bounded.throwIfAborted();
      return result;
    } finally {
      unsubscribe();
    }
  };
  return { source: connection.source, run };
}

const typePattern = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/;
export function issueArtifactSources(
  selectedRelay: () => RelayData | undefined,
  owner: { id: string },
  activation: AbortSignal,
): ArtifactSources {
  const capability: ArtifactSources = {
    open({ channelId, artifactType }) {
      if (!isIssuedOwner(owner) || activation.aborted) return;
      if (
        !sourceUuid(channelId) ||
        typeof artifactType !== "string" ||
        artifactType.length > 128 ||
        !typePattern.test(artifactType) ||
        artifactType.startsWith("buzz.") ||
        artifactType.slice(0, artifactType.lastIndexOf(".")) !== owner.id
      )
        throw new Error("Artifact type must belong to this plugin");
      const relay = selectedRelay();
      if (!relay) return;
      const connection = selectedConnection(
        relay,
        relay.snapshot(),
        activation,
      );
      if (!connection) return;
      return artifactSourceScope(connection, {
        channel: channelId,
        artifactType,
      });
    },
  };
  return Object.freeze(capability);
}

function requireOperation(id: string) {
  if (!sourceUuid(id)) throw new Error("Invalid artifact source operation ID");
  return id;
}

function artifactSourceScope(
  { source, run }: { source: ArtifactSourceTransport; run: Run },
  { channel, artifactType }: { channel: string; artifactType: string },
): ArtifactSourceScope {
  const { principal, limits } = source;
  const scope = () =>
    uuidv5(
      channel,
      `buzz.artifact-source.v1:${principal.viewer}:${artifactType}`,
    );
  const query = (scope: string, signal: AbortSignal, operation?: string) =>
    source.query(
      {
        artifact: "source",
        "#h": [channel],
        scope,
        ...(operation ? { operation } : {}),
      },
      signal,
    );
  const operationAt = async (scope: string, id: string, signal: AbortSignal) =>
    readSourceOperation(
      await query(scope, signal, requireOperation(id)),
      signal,
    );
  const readInventory = async (id: string, signal: AbortSignal) =>
    readSourceInventory(
      await query(id, signal),
      { ...principal, channel, scope: id },
      limits,
      signal,
    );
  const proofs = new WeakMap<
    ArtifactSourceProof,
    {
      event: RelayEvent;
      startedAt: number;
      rows: readonly ArtifactSourceRow[];
    }
  >();
  const requireProof = (proof: ArtifactSourceProof) => {
    const exact = proofs.get(proof);
    const now = Math.floor(Date.now() / 1_000);
    if (
      !exact ||
      now - exact.startedAt >= limits.proofSeconds ||
      exact.startedAt > now + 5
    )
      throw new Error("A fresh complete artifact source inventory is required");
    return exact;
  };

  const exactHead = async (
    coordinate: RevisionCoordinate,
    signal: AbortSignal,
  ) => {
    const { artifact, home, revision } = coordinate;
    if (!sourceUuid(artifact) || !sourceUuid(home) || !sourceHash(revision))
      throw new Error("Invalid artifact source revision coordinate");
    const events = await source.readEvents(
      [
        {
          kinds: [ARTIFACT_KIND],
          "#d": [artifact],
          "#h": [home],
          limit: 1,
          consistency: "strong",
        },
      ],
      signal,
      "artifact-source-head",
    );
    const [event] = events;
    if (
      events.length === 1 &&
      event?.id === revision &&
      event.pubkey === principal.viewer &&
      event.kind === ARTIFACT_KIND &&
      sourceTag(event, "type") === artifactType &&
      sourceTag(event, "d") === artifact &&
      sourceTag(event, "h") === home
    )
      return event;
  };
  const current = async (
    coordinate: RevisionCoordinate,
    signal: AbortSignal,
  ) => {
    const event = await exactHead(coordinate, signal);
    return event !== undefined && sourceTag(event, "ar-source") !== undefined;
  };
  const prepare = async (
    event: EventTemplate,
    { home, artifact, binding }: ReturnType<typeof sourceRevision>,
    active: AbortSignal,
  ): Promise<PreparedRevision> => {
    const declaration =
      binding === "unbound" ? binding : { ...binding, scope: await scope() };
    active.throwIfAborted();
    const signed = await source.signRevision(event, declaration, active);
    const coordinate = { home, artifact, revision: signed.id };
    return Object.freeze({
      ...coordinate,
      commit: (signal?: AbortSignal) =>
        run(signal, async (active) => {
          await source.publishRevision(signed, active).catch(() => {
            active.throwIfAborted();
            // A failed reply can follow a committed revision.
          });
          return current(coordinate, active);
        }),
    });
  };
  const adopt = async (
    input: { event: EventTemplate; binding: ArtifactSourceBinding },
    active: AbortSignal,
  ) => {
    const event = structuredClone(input.event);
    const candidate = sourceRevision(event, input.binding, artifactType);
    const prev = sourceTag(event, "prev");
    if (
      candidate.binding === "unbound" ||
      candidate.binding.dispatch !== undefined ||
      sourceTag(event, "op") !== "update" ||
      !sourceHash(prev)
    )
      throw new Error(
        "Legacy adoption requires an update of an exact revision",
      );
    const snapshot = await readInventory(await scope(), active);
    if (snapshot.proof || snapshot.generation === undefined)
      throw new Error("Legacy adoption requires enrolled, incomplete coverage");
    const head = await exactHead(
      { home: candidate.home, artifact: candidate.artifact, revision: prev },
      active,
    );
    if (!head || head.tags.some(([key]) => key === "ar-source"))
      throw new Error(
        "Legacy adoption requires the current legacy artifact head",
      );
    return prepare(event, candidate, active);
  };
  const handle: ArtifactSourceScope = {
    inventory: (options) =>
      run(options?.signal, async (active) => {
        const id = await scope();
        const snapshot = await readInventory(id, active);
        if (
          !snapshot.proof ||
          (await options?.verifyRows?.(snapshot.rows, active)) !== true
        )
          return { coverage: "incomplete", rows: snapshot.rows };
        active.throwIfAborted();
        const proof = Object.freeze({}) as ArtifactSourceProof;
        proofs.set(proof, { ...snapshot.proof, rows: snapshot.rows });
        return { coverage: "complete", rows: snapshot.rows, proof };
      }),
    operation: (id, signal) =>
      run(signal, async (active) => operationAt(await scope(), id, active)),
    reserve: (input, signal) =>
      run(signal, async (active) => {
        const { operation, resource, mode, proof } = input;
        const exact = requireProof(proof);
        if (!sourceHash(resource) || !sourceMode(mode))
          throw new Error("Invalid artifact source reservation");
        const id = await scope();
        await source.command(
          channel,
          {
            action: "reserve",
            scope: id,
            operation: requireOperation(operation),
            resource,
            mode,
            ...(mode === "sweep" ? { proof: exact.event } : {}),
          },
          active,
        );
        const result = await operationAt(id, operation, active);
        if (!result?.held || result.mode !== mode)
          throw new Error("Artifact source reservation is unconfirmed");
        return result;
      }),
    release: (input, signal) =>
      run(signal, async (active) => {
        if (input.outcome !== "confirmed" && input.outcome !== "never-started")
          throw new Error(
            "A terminal outcome is required to release an artifact source",
          );
        const operation = requireOperation(input.operation);
        const id = await scope();
        const existing = await operationAt(id, operation, active);
        if (existing && !existing.held) return;
        if (!existing) throw new Error("Artifact source operation unavailable");
        await source.command(
          channel,
          { action: "release", scope: id, operation },
          active,
        );
        const result = await operationAt(id, operation, active);
        if (!result || result.held)
          throw new Error("Artifact source release is unconfirmed");
      }),
    prepareRevision: (input, signal) =>
      run(signal, async (active) => {
        const { rows } = requireProof(input.proof);
        const event = structuredClone(input.event);
        const candidate = sourceRevision(event, input.binding, artifactType);
        const { binding } = candidate;
        if (
          binding === "unbound" ||
          (!binding.dispatch &&
            !rows.some(
              (row) =>
                row.artifact === candidate.artifact &&
                row.resource === binding.resource &&
                row.source === binding.source,
            ))
        )
          throw new Error(
            "A guarded revision needs an admitted binding or dispatch",
          );
        return prepare(event, candidate, active);
      }),
    prepareAdoption: (input, signal) =>
      run(signal, (active) => adopt(input, active)),
    prepareUnboundRevision: (input, signal) =>
      run(signal, (active) => {
        const event = structuredClone(input);
        return prepare(
          event,
          sourceRevision(event, "unbound", artifactType),
          active,
        );
      }),
    currentRevision: (coordinate, signal) =>
      run(signal, (active) => current(coordinate, active)),
  };
  return Object.freeze(handle);
}
