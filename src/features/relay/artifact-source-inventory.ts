import type {
  ArtifactSourceRow,
  readSourceInventory,
} from "./artifact-source-protocol";
import type { RelayEvent } from "./events";
import type { Run } from "./artifact-sources";

declare const proofBrand: unique symbol;
/** An in-memory handle for a complete inventory in this activation and scope. */
export type ArtifactSourceProof = { readonly [proofBrand]: true };
export type ArtifactSourceInventory = Readonly<{
  rows: readonly ArtifactSourceRow[];
  checkAccess(signal?: AbortSignal): Promise<boolean>;
}> &
  (
    | Readonly<{ coverage: "incomplete" }>
    | Readonly<{ coverage: "complete"; proof: ArtifactSourceProof }>
  );
export type InventoryOptions = Readonly<{
  signal?: AbortSignal;
  verifyRows?(
    rows: readonly ArtifactSourceRow[],
    signal: AbortSignal,
  ): boolean | Promise<boolean>;
}>;

type VerifiedInventory = {
  event: RelayEvent;
  startedAt: number;
  rows: readonly ArtifactSourceRow[];
  checkAccess: ArtifactSourceInventory["checkAccess"];
};

type RelayInventory = Awaited<ReturnType<typeof readSourceInventory>>;

function sameCut(original: RelayInventory, current: RelayInventory) {
  return (
    original.generation !== undefined &&
    original.generation === current.generation &&
    original.proof?.generation === current.proof?.generation &&
    JSON.stringify(original.rows) === JSON.stringify(current.rows)
  );
}

/** One scope owns its inventory cuts and their live visibility checks. */
export class SourceInventory {
  private readonly proofs = new WeakMap<
    ArtifactSourceProof,
    VerifiedInventory
  >();

  constructor(
    private readonly run: Run,
    private readonly readInventory: (
      signal: AbortSignal,
    ) => Promise<RelayInventory>,
    private readonly proofSeconds: number,
  ) {}

  async open(
    options: InventoryOptions | undefined,
    signal: AbortSignal,
  ): Promise<ArtifactSourceInventory> {
    const cut = await this.readInventory(signal);
    const { rows, proof: receipt } = cut;
    const checkAccess = this.accessFence(cut);
    if (!receipt || (await options?.verifyRows?.(rows, signal)) !== true)
      return Object.freeze({ coverage: "incomplete", rows, checkAccess });
    if (!(await checkAccess(signal)))
      throw new Error("Artifact source inventory changed during verification");
    signal.throwIfAborted();
    const proof = Object.freeze({}) as ArtifactSourceProof;
    this.proofs.set(proof, { ...receipt, rows, checkAccess });
    return Object.freeze({ coverage: "complete", rows, proof, checkAccess });
  }

  private accessFence(
    cut: RelayInventory,
  ): ArtifactSourceInventory["checkAccess"] {
    let valid = cut.generation !== undefined;
    return async (signal) => {
      if (!valid) return false;
      const current = await this.run(signal, (active) =>
        this.readInventory(active),
      ).catch(() => undefined);
      valid = valid && current !== undefined && sameCut(cut, current);
      return valid;
    };
  }

  async requireProof(proof: ArtifactSourceProof, signal: AbortSignal) {
    const exact = this.proofs.get(proof);
    if (!exact)
      throw new Error("A fresh complete artifact source inventory is required");
    if (!(await exact.checkAccess(signal))) {
      signal.throwIfAborted();
      throw new Error("The complete artifact source inventory is unavailable");
    }
    const now = Math.floor(Date.now() / 1_000);
    if (now - exact.startedAt >= this.proofSeconds || exact.startedAt > now + 5)
      throw new Error("The complete artifact source inventory expired");
    return exact;
  }
}
