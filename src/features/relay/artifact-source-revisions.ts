import type { EventTemplate } from "nostr-tools";
import { bytesToHex } from "nostr-tools/utils";
import { ARTIFACT_KIND, readHead } from "../agents/agent-config-artifacts";
import {
  type ArtifactSourceBinding,
  type ArtifactSourceOperation,
  type ArtifactSourceRow,
  type readSourceInventory,
  sourceHash,
  sourceRevision,
  sourceTag,
  sourceUuid,
} from "./artifact-source-protocol";
import type { ArtifactSourceTransport, Run } from "./artifact-sources";
import type { SavedSourceRevision } from "./artifact-source-journal";
import { eventDto, type RelayEvent } from "./events";

export type BoundRevision = ArtifactSourceBinding & { dispatch?: string };
export type BoundRevisionWrite = {
  event: EventTemplate;
  binding: BoundRevision;
};
export type Adoption = { event: EventTemplate; binding: ArtifactSourceBinding };
export type RevisionCoordinate = Readonly<{
  home: string;
  artifact: string;
  revision: string;
}>;
export type PreparedRevision = RevisionCoordinate & {
  commit(signal?: AbortSignal): Promise<boolean>;
};
export type RevisionGuard =
  | { kind: "unbound" }
  | { kind: "adoption"; previous: string }
  | { kind: "dispatch"; operation: string }
  | { kind: "bound"; previous: string; identity: string };

type Inventory = Awaited<ReturnType<typeof readSourceInventory>>;
const encoder = new TextEncoder();

async function digest(value: unknown) {
  return bytesToHex(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        encoder.encode(JSON.stringify(value)),
      ),
    ),
  );
}

function bindingIdentity(binding: ArtifactSourceBinding) {
  return digest([binding.resource, binding.source, binding.worker]);
}

function exactCoordinate(coordinate: RevisionCoordinate) {
  const { artifact, home, revision } = coordinate;
  if (![artifact, home].every(sourceUuid) || !sourceHash(revision))
    throw new Error("Invalid artifact source revision coordinate");
  return { artifact, home, revision };
}

function adoptionParent(
  event: EventTemplate,
  binding: BoundRevision | "unbound",
) {
  if (binding === "unbound" || binding.dispatch !== undefined)
    throw new Error("Legacy adoption requires a binding without a dispatch");
  const prev = sourceTag(event, "prev");
  if (sourceTag(event, "op") !== "update" || !sourceHash(prev))
    throw new Error("Legacy adoption requires an update of an exact revision");
  return prev;
}

export class SourceRevisions {
  constructor(
    private readonly options: {
      source: ArtifactSourceTransport;
      artifactType: string;
      run: Run;
      scope(): Promise<string>;
      consumerId: string | undefined;
      inventory(signal: AbortSignal): Promise<Inventory>;
      operation(
        id: string,
        signal: AbortSignal,
      ): Promise<ArtifactSourceOperation | null>;
    },
  ) {}

  private get source() {
    return this.options.source;
  }

  private async journalScope() {
    const { community, relayAuthor } = this.source.principal;
    return JSON.stringify([
      community,
      relayAuthor,
      await this.options.scope(),
      this.options.consumerId,
    ]);
  }

  private matches(event: RelayEvent, coordinate: RevisionCoordinate) {
    return (
      event.id === coordinate.revision &&
      event.pubkey === this.source.principal.viewer &&
      event.kind === ARTIFACT_KIND &&
      sourceTag(event, "type") === this.options.artifactType &&
      sourceTag(event, "d") === coordinate.artifact &&
      sourceTag(event, "h") === coordinate.home
    );
  }

  private async exactHead(coordinate: RevisionCoordinate, signal: AbortSignal) {
    const { artifact, home } = exactCoordinate(coordinate);
    const event = await readHead(
      (filters, { signal }) =>
        this.source.readEvents(filters, signal, "artifact-source-head"),
      home,
      artifact,
      signal,
    );
    if (event && this.matches(event, coordinate)) return event;
  }

  async currentRevision(coordinate: RevisionCoordinate, signal: AbortSignal) {
    const event = await this.exactHead(coordinate, signal);
    return event !== undefined && sourceTag(event, "ar-source") !== undefined;
  }

  private async prepare(
    event: EventTemplate,
    { home, artifact, binding }: ReturnType<typeof sourceRevision>,
    guard: RevisionGuard,
    signal: AbortSignal,
  ): Promise<PreparedRevision> {
    const declaration =
      binding === "unbound"
        ? binding
        : { ...binding, scope: await this.options.scope() };
    signal.throwIfAborted();
    const signed = eventDto(
      await this.source.signRevision(event, declaration, signal),
    );
    const expected = { home, artifact, revision: signed.id };
    if (!this.matches(signed, expected))
      throw new Error("The signed artifact source coordinate changed");
    const coordinate = await this.source.journal.save(
      await this.journalScope(),
      {
        coordinate: expected,
        guard,
        intent: await digest([
          event.kind,
          event.created_at,
          event.content,
          event.tags,
          declaration,
          guard,
        ]),
        wire: JSON.stringify(signed),
      },
    );
    return Object.freeze({
      ...coordinate,
      commit: (signal?: AbortSignal) =>
        this.options.run(signal, (active) => this.resume(coordinate, active)),
    });
  }

  async prepareRevision(
    input: BoundRevisionWrite,
    rows: readonly ArtifactSourceRow[],
    signal: AbortSignal,
  ) {
    const event = structuredClone(input.event);
    const candidate = sourceRevision(
      event,
      input.binding,
      this.options.artifactType,
    );
    const { binding, artifact } = candidate;
    if (binding === "unbound")
      throw new Error("A guarded revision requires a source binding");
    if (binding.dispatch)
      return this.prepare(
        event,
        candidate,
        { kind: "dispatch", operation: binding.dispatch },
        signal,
      );
    const previous = sourceTag(event, "prev");
    const identity = await bindingIdentity(binding);
    if (
      !sourceHash(previous) ||
      !(await this.hasBinding(rows, { artifact, previous, identity }))
    )
      throw new Error("A guarded revision needs the current admitted binding");
    return this.prepare(
      event,
      candidate,
      { kind: "bound", previous, identity },
      signal,
    );
  }

  async adopt(input: Adoption, signal: AbortSignal) {
    const event = structuredClone(input.event);
    const candidate = sourceRevision(
      event,
      input.binding,
      this.options.artifactType,
    );
    const prev = adoptionParent(event, candidate.binding);
    await this.requireLegacyHead({ ...candidate, revision: prev }, signal);
    return this.prepare(
      event,
      candidate,
      { kind: "adoption", previous: prev },
      signal,
    );
  }

  unbound(input: EventTemplate, signal: AbortSignal) {
    const event = structuredClone(input);
    return this.prepare(
      event,
      sourceRevision(event, "unbound", this.options.artifactType),
      { kind: "unbound" },
      signal,
    );
  }

  private async requireLegacyHead(
    previous: RevisionCoordinate,
    signal: AbortSignal,
  ) {
    const snapshot = await this.options.inventory(signal);
    if (snapshot.proof || snapshot.generation === undefined)
      throw new Error("Legacy adoption requires enrolled, incomplete coverage");
    const head = await this.exactHead(previous, signal);
    if (!head || head.tags.some(([key]) => key === "ar-source"))
      throw new Error(
        "Legacy adoption requires the current legacy artifact head",
      );
  }

  private async hasBinding(
    rows: readonly ArtifactSourceRow[],
    expected: { artifact: string; previous: string; identity: string },
  ) {
    const row = rows.find((row) => row.artifact === expected.artifact);
    return (
      row?.revision === expected.previous &&
      (await bindingIdentity(row)) === expected.identity
    );
  }

  private async dispatchHeld(
    operation: string,
    admitted: boolean,
    signal: AbortSignal,
  ) {
    const claim = await this.options.operation(operation, signal);
    return (
      claim?.held === true &&
      claim.mode === "dispatch" &&
      claim.admitted === admitted
    );
  }

  private async canReplay(
    { guard, coordinate }: SavedSourceRevision,
    signal: AbortSignal,
  ) {
    switch (guard.kind) {
      case "unbound":
        // The relay applies head CAS and rejects unbinding an enrolled member.
        return true;
      case "adoption":
        await this.requireLegacyHead(
          { ...coordinate, revision: guard.previous },
          signal,
        );
        return true;
      case "bound": {
        const cut = await this.options.inventory(signal);
        return (
          !!cut.proof &&
          this.hasBinding(cut.rows, { ...guard, artifact: coordinate.artifact })
        );
      }
      case "dispatch": {
        const cut = await this.options.inventory(signal);
        // This observation alone cannot authorize a write. The relay matches the
        // resource, operation, scope and head atomically against the signed event.
        return !!cut.proof && this.dispatchHeld(guard.operation, false, signal);
      }
    }
  }

  private async confirmed(
    { guard, coordinate }: SavedSourceRevision,
    signal: AbortSignal,
  ) {
    if (!(await this.currentRevision(coordinate, signal))) return false;
    if (guard.kind === "unbound") return true;
    const { rows, proof } = await this.options.inventory(signal);
    const visible = rows.some(
      (row) =>
        row.artifact === coordinate.artifact &&
        row.home === coordinate.home &&
        row.revision === coordinate.revision,
    );
    if (!visible) return false;
    if (guard.kind !== "dispatch") return true;
    // A relay can keep existing rows and held claims readable in recovery mode.
    return !!proof && this.dispatchHeld(guard.operation, true, signal);
  }

  async resume(coordinate: RevisionCoordinate, signal: AbortSignal) {
    const expected = exactCoordinate(coordinate);
    const scope = await this.journalScope();
    const entry = await this.source.journal.read(scope, expected.revision);
    if (!entry || !this.ownsRevision(entry, expected)) return false;
    const current = await this.confirmed(entry, signal);
    if (!current && !(await this.replay(entry, signal))) return false;
    await this.source.journal.confirm(scope, expected.revision);
    return true;
  }

  private ownsRevision(
    { coordinate, guard }: SavedSourceRevision,
    expected: RevisionCoordinate,
  ) {
    const fields = ["home", "artifact", "revision"] as const;
    if (!fields.every((field) => coordinate[field] === expected[field]))
      return false;
    return (
      !this.options.consumerId || ["bound", "dispatch"].includes(guard.kind)
    );
  }

  private async replay(entry: SavedSourceRevision, signal: AbortSignal) {
    if (!entry.wire || !(await this.canReplay(entry, signal))) return false;
    const signed = eventDto(JSON.parse(entry.wire));
    if (!this.matches(signed, entry.coordinate))
      throw new Error("Invalid saved artifact source revision");
    signal.throwIfAborted();
    await this.source.publishRevision(signed, signal).catch(() => {
      signal.throwIfAborted();
      // A failed reply can follow a committed revision.
    });
    return this.confirmed(entry, signal);
  }
}
