import type { EventTemplate } from "nostr-tools";
import { ARTIFACT_KIND, readHead } from "../agents/agent-config-artifacts";
import {
  type ArtifactSourceBinding,
  type ArtifactSourceRow,
  sourceHash,
  sourceRevision,
  sourceTag,
  sourceUuid,
} from "./artifact-source-protocol";
import type { ArtifactSourceTransport, Run } from "./artifact-sources";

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
      inventory(
        signal: AbortSignal,
      ): Promise<{ generation: number | undefined; proof?: unknown }>;
    },
  ) {}

  private get source() {
    return this.options.source;
  }

  private async exactHead(coordinate: RevisionCoordinate, signal: AbortSignal) {
    const { artifact, home, revision } = coordinate;
    if (![artifact, home].every(sourceUuid) || !sourceHash(revision))
      throw new Error("Invalid artifact source revision coordinate");
    const event = await readHead(
      (filters, { signal }) =>
        this.source.readEvents(filters, signal, "artifact-source-head"),
      home,
      artifact,
      signal,
    );
    if (event?.id !== revision) return;
    if (
      event.pubkey !== this.source.principal.viewer ||
      event.kind !== ARTIFACT_KIND
    )
      return;
    if (
      sourceTag(event, "type") === this.options.artifactType &&
      sourceTag(event, "h") === home
    )
      return event;
  }

  async currentRevision(coordinate: RevisionCoordinate, signal: AbortSignal) {
    const event = await this.exactHead(coordinate, signal);
    return event !== undefined && sourceTag(event, "ar-source") !== undefined;
  }

  private async prepare(
    event: EventTemplate,
    { home, artifact, binding }: ReturnType<typeof sourceRevision>,
    signal: AbortSignal,
  ): Promise<PreparedRevision> {
    const declaration =
      binding === "unbound"
        ? binding
        : { ...binding, scope: await this.options.scope() };
    signal.throwIfAborted();
    const signed = await this.source.signRevision(event, declaration, signal);
    const coordinate = { home, artifact, revision: signed.id };
    return Object.freeze({
      ...coordinate,
      commit: (signal?: AbortSignal) =>
        this.options.run(signal, async (active) => {
          await this.source.publishRevision(signed, active).catch(() => {
            active.throwIfAborted();
            // A failed reply can follow a committed revision.
          });
          return this.currentRevision(coordinate, active);
        }),
    });
  }

  prepareRevision(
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
    const admitted = rows.some(
      (row) =>
        row.artifact === artifact &&
        row.resource === binding.resource &&
        row.source === binding.source,
    );
    if (!binding.dispatch && !admitted)
      throw new Error(
        "A guarded revision needs an admitted binding or dispatch",
      );
    return this.prepare(event, candidate, signal);
  }

  async adopt(input: Adoption, signal: AbortSignal) {
    const event = structuredClone(input.event);
    const candidate = sourceRevision(
      event,
      input.binding,
      this.options.artifactType,
    );
    const prev = adoptionParent(event, candidate.binding);
    const snapshot = await this.options.inventory(signal);
    if (snapshot.proof || snapshot.generation === undefined)
      throw new Error("Legacy adoption requires enrolled, incomplete coverage");
    const head = await this.exactHead(
      { home: candidate.home, artifact: candidate.artifact, revision: prev },
      signal,
    );
    if (!head || head.tags.some(([key]) => key === "ar-source"))
      throw new Error(
        "Legacy adoption requires the current legacy artifact head",
      );
    return this.prepare(event, candidate, signal);
  }

  unbound(input: EventTemplate, signal: AbortSignal) {
    const event = structuredClone(input);
    return this.prepare(
      event,
      sourceRevision(event, "unbound", this.options.artifactType),
      signal,
    );
  }
}
