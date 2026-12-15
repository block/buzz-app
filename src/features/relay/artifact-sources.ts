import type { EventTemplate } from "nostr-tools";
import { uuidv5 } from "../agents/agent-config-artifacts";
import { isIssuedOwner } from "../../plugins/provenance";
import {
  type ArtifactSourceLimits,
  type ArtifactSourceMode,
  type ArtifactSourceOperation,
  type SourceCommand,
  type SourcePrincipal,
  readSourceInventory,
  readSourceOperation,
  sourceHash,
  sourceMode,
  sourceUuid,
} from "./artifact-source-protocol";
import {
  SourceRevisions,
  type Adoption,
  type BoundRevision,
  type BoundRevisionWrite,
  type PreparedRevision,
  type RevisionCoordinate,
} from "./artifact-source-revisions";
import type { RelayEvent } from "./events";
import type { ReadTransport } from "./transport";
import type { RelayData, RelaySnapshot } from "./service";
import type { ArtifactSourceJournal } from "./artifact-source-journal";
import {
  SourceInventory,
  type ArtifactSourceInventory,
  type ArtifactSourceProof,
  type InventoryOptions,
} from "./artifact-source-inventory";

export type {
  ArtifactSourceInventory,
  ArtifactSourceProof,
} from "./artifact-source-inventory";

type Reservation = Readonly<{
  operation: string;
  resource: string;
  mode: ArtifactSourceMode;
  proof: ArtifactSourceProof;
}>;
type Release = { operation: string; outcome: "confirmed" | "never-started" };
type GuardedRevision = BoundRevisionWrite & { proof: ArtifactSourceProof };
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
  release(input: Release, signal?: AbortSignal): Promise<void>;
  /** Save the returned coordinate before commit. Reopen it with resumeRevision after restart. */
  prepareRevision(
    input: GuardedRevision,
    signal?: AbortSignal,
  ): Promise<PreparedRevision>;
  prepareAdoption(
    input: Adoption,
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
  /** Reopen the saved signed revision and confirm it is the exact current head. */
  resumeRevision(
    coordinate: RevisionCoordinate,
    signal?: AbortSignal,
  ): Promise<boolean>;
}>;
type SourceTarget = Readonly<{ channelId: string; artifactType: string }>;
type SourceConsumer = Readonly<{ context: object; pluginId: string }>;
export type ConsumerArtifactSourceScope = Omit<
  ArtifactSourceScope,
  "prepareAdoption" | "prepareUnboundRevision"
> &
  Readonly<{ isCurrent(): boolean }>;
export type ArtifactSources = Readonly<{
  open(scope: SourceTarget): ArtifactSourceScope | undefined;
  /** The provider selects the allowed consumer and coordinate before opening. */
  openForConsumer(
    input: SourceTarget & { consumer: SourceConsumer },
  ): ConsumerArtifactSourceScope | undefined;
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
  journal: ArtifactSourceJournal;
  query(filter: SourceFilter, signal: AbortSignal): Promise<Response>;
  command(
    channel: string,
    command: SourceCommand,
    signal: AbortSignal,
  ): Promise<void>;
  signRevision(
    event: EventTemplate,
    binding: (BoundRevision & { scope: string }) | "unbound",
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

export type Run = <T>(
  signal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
) => Promise<T>;

function selectedConnection(
  relay: RelayData,
  snapshot: RelaySnapshot,
  activation: AbortSignal,
) {
  const connection = connections.get(snapshot.session);
  if (snapshot.status !== "ready" || snapshot.cached) return;
  if (!connection || connection.signal.aborted) return;
  if (snapshot.viewer !== connection.source.principal.viewer) return;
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
  const isCurrent = () =>
    relay.snapshot() === snapshot &&
    !activation.aborted &&
    !connection.signal.aborted;
  return { source: connection.source, run, isCurrent };
}

const typePattern = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/;
function requireArtifactType(value: string, owner: string) {
  const valid =
    typeof value === "string" && value.length <= 128 && typePattern.test(value);
  if (!valid || value.startsWith("buzz."))
    throw new Error("Artifact type must belong to this plugin");
  if (value.slice(0, value.lastIndexOf(".")) !== owner)
    throw new Error("Artifact type must belong to this plugin");
}

export function issueArtifactSources(
  selectedRelay: () => RelayData | undefined,
  owner: { id: string },
  activation: AbortSignal,
  consumerActivation: (consumer: SourceConsumer) => AbortSignal | undefined,
): ArtifactSources {
  const openScope = (
    { channelId, artifactType }: SourceTarget,
    lifetime: AbortSignal,
    consumerId?: string,
  ) => {
    if (!isIssuedOwner(owner) || lifetime.aborted) return;
    if (!sourceUuid(channelId))
      throw new Error("Invalid artifact source channel");
    requireArtifactType(artifactType, owner.id);
    const relay = selectedRelay();
    if (!relay) return;
    const connection = selectedConnection(relay, relay.snapshot(), lifetime);
    if (!connection) return;
    const scope = new SourceScope(connection, {
      channel: channelId,
      artifactType,
      consumerId,
    });
    return { handle: scope.handle(), isCurrent: connection.isCurrent };
  };
  const capability: ArtifactSources = {
    open(scope) {
      return openScope(scope, activation)?.handle;
    },
    openForConsumer({ consumer, ...scope }) {
      const downstream = consumerActivation(consumer);
      if (!downstream) return;
      const opened = openScope(
        scope,
        AbortSignal.any([activation, downstream]),
        consumer.pluginId,
      );
      if (!opened) return;
      const {
        inventory,
        reserve,
        release,
        operation,
        prepareRevision,
        currentRevision,
        resumeRevision,
      } = opened.handle;
      return Object.freeze({
        inventory,
        reserve,
        release,
        operation,
        prepareRevision,
        currentRevision,
        resumeRevision,
        isCurrent: opened.isCurrent,
      });
    },
  };
  return Object.freeze(capability);
}

type Connection = { source: ArtifactSourceTransport; run: Run };
type Enrollment = {
  channel: string;
  artifactType: string;
  consumerId: string | undefined;
};
function requireOperation(id: string) {
  if (!sourceUuid(id)) throw new Error("Invalid artifact source operation ID");
  return id;
}

class SourceScope {
  private readonly inventory: SourceInventory;

  constructor(
    private readonly connection: Connection,
    private readonly enrollment: Enrollment,
  ) {
    this.inventory = new SourceInventory(
      connection.run,
      (signal) => this.readInventory(signal),
      connection.source.limits.proofSeconds,
    );
  }

  private get source() {
    return this.connection.source;
  }

  private scope() {
    const { channel, artifactType } = this.enrollment;
    const { viewer } = this.source.principal;
    return uuidv5(channel, `buzz.artifact-source.v1:${viewer}:${artifactType}`);
  }

  private query(scope: string, signal: AbortSignal, operation?: string) {
    return this.source.query(
      {
        artifact: "source",
        "#h": [this.enrollment.channel],
        scope,
        ...(operation ? { operation } : {}),
      },
      signal,
    );
  }

  private async readInventory(signal: AbortSignal) {
    const scope = await this.scope();
    const { principal, limits } = this.source;
    return readSourceInventory(
      await this.query(scope, signal),
      { ...principal, channel: this.enrollment.channel, scope },
      limits,
      signal,
    );
  }

  private async operationAt(scope: string, id: string, signal: AbortSignal) {
    return readSourceOperation(
      await this.query(scope, signal, requireOperation(id)),
      signal,
    );
  }

  private async reserve(input: Reservation, signal: AbortSignal) {
    const { operation, resource, mode, proof } = input;
    const exact = await this.inventory.requireProof(proof, signal);
    if (!sourceHash(resource) || !sourceMode(mode))
      throw new Error("Invalid artifact source reservation");
    const scope = await this.scope();
    await this.source.command(
      this.enrollment.channel,
      {
        action: "reserve",
        scope,
        operation: requireOperation(operation),
        resource,
        mode,
        ...(mode === "sweep" ? { proof: exact.event } : {}),
      },
      signal,
    );
    const result = await this.operationAt(scope, operation, signal);
    if (!result?.held || result.mode !== mode)
      throw new Error("Artifact source reservation is unconfirmed");
    return result;
  }

  private async release(input: Release, signal: AbortSignal) {
    const terminal =
      input.outcome === "confirmed" || input.outcome === "never-started";
    if (!terminal)
      throw new Error(
        "A terminal outcome is required to release an artifact source",
      );
    const operation = requireOperation(input.operation);
    const scope = await this.scope();
    const existing = await this.operationAt(scope, operation, signal);
    if (!existing) throw new Error("Artifact source operation unavailable");
    if (!existing.held) return;
    await this.source.command(
      this.enrollment.channel,
      { action: "release", scope, operation },
      signal,
    );
    const result = await this.operationAt(scope, operation, signal);
    if (result?.held !== false)
      throw new Error("Artifact source release is unconfirmed");
  }

  handle(): ArtifactSourceScope {
    const { run, source } = this.connection;
    const revisions = new SourceRevisions({
      run,
      source,
      artifactType: this.enrollment.artifactType,
      consumerId: this.enrollment.consumerId,
      scope: () => this.scope(),
      inventory: (signal) => this.readInventory(signal),
      operation: async (id, signal) =>
        this.operationAt(await this.scope(), id, signal),
    });
    const handle: ArtifactSourceScope = {
      inventory: (options) =>
        run(options?.signal, (active) => this.inventory.open(options, active)),
      operation: (id, signal) =>
        run(signal, async (active) =>
          this.operationAt(await this.scope(), id, active),
        ),
      reserve: (input, signal) =>
        run(signal, (active) => this.reserve(input, active)),
      release: (input, signal) =>
        run(signal, (active) => this.release(input, active)),
      prepareRevision: (input, signal) => {
        const { event, binding, proof } = input;
        const candidate = structuredClone({ event, binding });
        return run(signal, async (active) =>
          revisions.prepareRevision(
            candidate,
            (await this.inventory.requireProof(proof, active)).rows,
            active,
          ),
        );
      },
      prepareAdoption: (input, signal) =>
        run(signal, (active) => revisions.adopt(input, active)),
      prepareUnboundRevision: (event, signal) =>
        run(signal, (active) => revisions.unbound(event, active)),
      currentRevision: (coordinate, signal) =>
        run(signal, (active) => revisions.currentRevision(coordinate, active)),
      resumeRevision: (coordinate, signal) =>
        run(signal, (active) => revisions.resume(coordinate, active)),
    };
    return Object.freeze(handle);
  }
}
