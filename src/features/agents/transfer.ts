import { invoke, isTauri } from "@tauri-apps/api/core";

export type AgentTransferState =
  | "UPLOADING"
  | "READY"
  | "CLAIMED"
  | "COMPLETED"
  | "CANCELED"
  | "EXPIRED"
  | "CLAIM_EXPIRED"
  | "UNKNOWN";

export type AgentTransferItem = Readonly<{
  itemId: string;
  pubkey: string;
  name: string;
  installed: boolean;
}>;

export type AgentTransfer = Readonly<{
  transferId: string;
  state: AgentTransferState;
  itemCount: number;
  /** Whole Unix seconds, or null when unknown. */
  expiresAt: number | null;
  direction: "outgoing" | "incoming";
  canReceive: boolean;
  canCancel: boolean;
  /** Local paused rows for outgoing transfers; empty for incoming transfers. */
  items: readonly AgentTransferItem[];
}>;

export type AgentTransferList = Readonly<{
  available: boolean;
  transfers: readonly AgentTransfer[];
}>;

export type AgentTransferInstallStatus =
  | "installed"
  | "repaired"
  | "existing"
  | "blocked"
  | "relink";

export type AgentTransferResult = Readonly<{
  pubkey: string;
  name: string;
  status: AgentTransferInstallStatus;
  message: string;
}>;

export type AgentTransferArgs = Readonly<{
  owner: string;
  transferId: string;
}>;

export type AgentTransferHost = Readonly<{
  list(args: Readonly<{ owner: string }>): Promise<AgentTransferList>;
  send(
    args: Readonly<{ owner: string; pubkeys: readonly string[] }>,
  ): Promise<string>;
  receive(args: AgentTransferArgs): Promise<readonly AgentTransferResult[]>;
  cancel(args: AgentTransferArgs): Promise<void>;
  resume(
    args: AgentTransferArgs & Readonly<{ pubkeys: readonly string[] }>,
  ): Promise<void>;
  cleanup(
    args: AgentTransferArgs & Readonly<{ pubkeys: readonly string[] }>,
  ): Promise<void>;
}>;

export type TransferableAgent = Readonly<{
  pubkey: string;
  name: string;
  type: string;
  relays: readonly string[];
  busy: boolean;
}>;

export type AgentTransferControls = Readonly<{
  owner(): string | undefined;
  localAgents(): readonly TransferableAgent[];
  anyBusy(): boolean;
  holdForTransfer(): Promise<(() => Promise<void>) | null>;
  refresh(): Promise<void>;
  subscribe(listener: () => void): () => void;
}>;

const UNAVAILABLE_LIST: AgentTransferList = Object.freeze({
  available: false,
  transfers: [],
});

export function nativeAgentTransferHost(): AgentTransferHost {
  if (!isTauri()) {
    const unavailable = async (): Promise<never> => {
      throw new Error("Agent transfers are only available in the desktop app.");
    };
    return {
      list: async () => UNAVAILABLE_LIST,
      send: unavailable,
      receive: unavailable,
      cancel: unavailable,
      resume: unavailable,
      cleanup: unavailable,
    };
  }
  return {
    list: ({ owner }) =>
      invoke<AgentTransferList>("app_agent_transfer_list", { owner }),
    send: ({ owner, pubkeys }) =>
      invoke<string>("app_agent_transfer_send", { owner, pubkeys }),
    receive: ({ owner, transferId }) =>
      invoke<AgentTransferResult[]>("app_agent_transfer_receive", {
        owner,
        transferId,
      }),
    cancel: ({ owner, transferId }) =>
      invoke<void>("app_agent_transfer_cancel", { owner, transferId }),
    resume: ({ owner, transferId, pubkeys }) =>
      invoke<void>("app_agent_transfer_resume", { owner, transferId, pubkeys }),
    cleanup: ({ owner, transferId, pubkeys }) =>
      invoke<void>("app_agent_transfer_cleanup", {
        owner,
        transferId,
        pubkeys,
      }),
  };
}

/** Outgoing paused items that may safely be restored on this computer.
 * CLAIM_EXPIRED requires confirming cancel first so both Macs cannot run. */
export function resumableItems(
  transfer: AgentTransfer,
): readonly AgentTransferItem[] {
  if (transfer.direction !== "outgoing" || transfer.items.length === 0) {
    return [];
  }
  if (transfer.state === "CANCELED" || transfer.state === "EXPIRED") {
    return transfer.items;
  }
  if (transfer.state === "COMPLETED") {
    return transfer.items.filter((item) => !item.installed);
  }
  return [];
}

/** Outgoing paused items confirmed installed elsewhere and eligible for
 * local-only removal on this computer. */
export function cleanableItems(
  transfer: AgentTransfer,
): readonly AgentTransferItem[] {
  if (transfer.direction !== "outgoing" || transfer.state !== "COMPLETED") {
    return [];
  }
  return transfer.items.filter((item) => item.installed);
}

/** Whether any outcome installed, repaired, or installed-pending-relink native
 * state and needs a reload before runners read it. */
export function needsReloadAfterReceive(
  results: readonly AgentTransferResult[],
): boolean {
  return results.some(
    (result) =>
      result.status === "installed" ||
      result.status === "repaired" ||
      result.status === "relink",
  );
}

/** Holds local turns and listeners, flushes pending agent-state writes,
 * pauses and uploads the selected idle owned agents, and refreshes the agent
 * list before releasing the hold even if sending fails. */
export async function sendAgents(
  controls: AgentTransferControls,
  host: AgentTransferHost,
  pubkeys: readonly string[],
): Promise<string> {
  const owner = controls.owner();
  if (!owner) {
    throw new Error("Sign in to your account before moving local agents.");
  }
  const byPubkey = new Map(
    controls.localAgents().map((agent) => [agent.pubkey, agent]),
  );
  const selected: string[] = [];
  const seen = new Set<string>();
  for (const pubkey of pubkeys) {
    if (seen.has(pubkey)) continue;
    const candidate = byPubkey.get(pubkey);
    if (!candidate) {
      throw new Error("Only live local agents you own can be moved.");
    }
    if (candidate.busy) {
      throw new Error(
        `Wait until ${candidate.name} finishes its current work before moving it.`,
      );
    }
    seen.add(pubkey);
    selected.push(pubkey);
  }
  if (selected.length === 0) {
    throw new Error("Choose at least one local agent to move.");
  }

  const release = await controls.holdForTransfer();
  if (!release) {
    throw new Error(
      "Wait until your local agents finish their current work before moving them.",
    );
  }

  let sendError: unknown;
  let transferId: string | undefined;
  try {
    transferId = await host.send({ owner, pubkeys: selected });
  } catch (error) {
    sendError = error;
  } finally {
    // Refresh while the hold is still active so moved agents' runners are
    // dropped before remaining agents are released to resume.
    try {
      await controls.refresh();
    } catch (refreshError) {
      if (sendError === undefined) sendError = refreshError;
    } finally {
      await release();
    }
  }
  if (sendError !== undefined) throw sendError;
  if (transferId === undefined) {
    throw new Error("Transfer did not return an ID.");
  }
  return transferId;
}

export async function receiveTransfer(
  controls: AgentTransferControls,
  host: AgentTransferHost,
  transferId: string,
): Promise<readonly AgentTransferResult[]> {
  const owner = controls.owner();
  if (!owner) {
    throw new Error("Sign in to your account before receiving agents.");
  }
  // Do not refresh the current page's in-memory agent list before reload:
  // newly installed or repaired rows would see a stale in-memory state cache.
  return host.receive({ owner, transferId });
}

export async function cancelTransfer(
  controls: AgentTransferControls,
  host: AgentTransferHost,
  transferId: string,
): Promise<void> {
  const owner = controls.owner();
  if (!owner) {
    throw new Error("Sign in to your account before canceling a transfer.");
  }
  // Caller reloads the app so restored identities and state are read fresh.
  await host.cancel({ owner, transferId });
}

export async function resumeTransfer(
  controls: AgentTransferControls,
  host: AgentTransferHost,
  transferId: string,
  pubkeys: readonly string[],
): Promise<void> {
  const owner = controls.owner();
  if (!owner) {
    throw new Error("Sign in to your account before resuming agents.");
  }
  if (pubkeys.length === 0) {
    throw new Error("No paused agents can be resumed from this transfer.");
  }
  // Caller reloads the app so restored identities and state are read fresh.
  await host.resume({ owner, transferId, pubkeys });
}

export async function cleanupTransfer(
  controls: AgentTransferControls,
  host: AgentTransferHost,
  transferId: string,
  pubkeys: readonly string[],
): Promise<void> {
  const owner = controls.owner();
  if (!owner) {
    throw new Error("Sign in to your account before removing local copies.");
  }
  if (pubkeys.length === 0) {
    throw new Error("No moved agents can be removed from this transfer.");
  }
  try {
    await host.cleanup({ owner, transferId, pubkeys });
  } finally {
    await controls.refresh().catch(() => {});
  }
}
