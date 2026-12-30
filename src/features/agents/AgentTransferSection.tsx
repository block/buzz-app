import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Badge, type BadgeTone } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { InlineHeader } from "../../shared/design-system/ui/Header";
import { PreferenceRow } from "../../shared/design-system/ui/PreferenceRow";
import { SettingsGroup } from "../../shared/design-system/ui/SettingsGroup";
import { ToastNotice } from "../../shared/design-system/ui/Toast";
import { agentTransferControls, type Agents } from "./service";
import {
  cancelTransfer,
  cleanableItems,
  cleanupTransfer,
  nativeAgentTransferHost,
  needsReloadAfterReceive,
  receiveTransfer,
  resumableItems,
  resumeTransfer,
  sendAgents,
  type AgentTransfer,
  type AgentTransferControls,
  type AgentTransferHost,
  type AgentTransferInstallStatus,
  type AgentTransferResult,
  type AgentTransferState,
  type TransferableAgent,
} from "./transfer";

type ConfirmAction =
  | { kind: "receive"; transfer: AgentTransfer }
  | { kind: "cancel"; transfer: AgentTransfer }
  | {
      kind: "resume";
      transfer: AgentTransfer;
      pubkeys: readonly string[];
      names: readonly string[];
    }
  | {
      kind: "cleanup";
      transfer: AgentTransfer;
      pubkeys: readonly string[];
      names: readonly string[];
    };

const STATE_PRESENTATION: Record<
  AgentTransferState,
  Readonly<{ label: string; tone: BadgeTone }>
> = {
  UPLOADING: { label: "Uploading", tone: "neutral" },
  READY: { label: "Ready to receive", tone: "neutral" },
  CLAIMED: { label: "Receiving elsewhere", tone: "warning" },
  COMPLETED: { label: "Completed", tone: "success" },
  CANCELED: { label: "Canceled", tone: "neutral" },
  EXPIRED: { label: "Expired", tone: "warning" },
  CLAIM_EXPIRED: { label: "Claim expired", tone: "warning" },
  UNKNOWN: { label: "Status unavailable", tone: "warning" },
};

const RESULT_PRESENTATION: Record<
  AgentTransferInstallStatus,
  Readonly<{ label: string; tone: BadgeTone }>
> = {
  installed: { label: "Installed", tone: "success" },
  repaired: { label: "Key repaired", tone: "success" },
  existing: { label: "Already here", tone: "neutral" },
  relink: { label: "Needs relink", tone: "warning" },
  blocked: { label: "Blocked", tone: "danger" },
};

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return "Something went wrong. Try again.";
}

function formatExpiry(expiresAt: number | null): string | null {
  if (expiresAt === null || !Number.isFinite(expiresAt)) return null;
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(expiresAt * 1000));
  } catch {
    return null;
  }
}

function agentCountLabel(count: number): string {
  return count === 1 ? "1 agent" : `${count} agents`;
}

function summarizeNames(
  names: readonly string[],
  fallbackCount: number,
): string {
  if (names.length === 0) return agentCountLabel(fallbackCount);
  if (names.length <= 3) return names.join(", ");
  return `${names.slice(0, 3).join(", ")} +${names.length - 3} more`;
}

function defaultReload() {
  window.location.reload();
}

export function AgentTransferSection({
  agents,
  active = true,
  controls: providedControls,
  host: providedHost,
  reload = defaultReload,
}: {
  agents?: Agents | undefined;
  active?: boolean;
  controls?: AgentTransferControls | undefined;
  host?: AgentTransferHost | undefined;
  reload?: () => void;
}) {
  const controls = useMemo(
    () => providedControls ?? agentTransferControls(agents),
    [providedControls, agents],
  );
  const host = useMemo(
    () => providedHost ?? nativeAgentTransferHost(),
    [providedHost],
  );

  const [owner, setOwner] = useState<string | undefined>(() =>
    controls?.owner(),
  );
  const [localAgents, setLocalAgents] = useState<readonly TransferableAgent[]>(
    () => controls?.localAgents() ?? [],
  );
  const [anyBusy, setAnyBusy] = useState<boolean>(
    () => controls?.anyBusy() ?? false,
  );

  useEffect(() => {
    if (!controls) {
      setOwner(undefined);
      setLocalAgents([]);
      setAnyBusy(false);
      return;
    }
    const sync = () => {
      setOwner(controls.owner());
      setLocalAgents(controls.localAgents());
      setAnyBusy(controls.anyBusy());
    };
    sync();
    return controls.subscribe(sync);
  }, [controls]);

  const [available, setAvailable] = useState(false);
  const [transfers, setTransfers] = useState<readonly AgentTransfer[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [sendOpen, setSendOpen] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState(false);

  const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
  const [working, setWorking] = useState(false);
  const [receiveOutcome, setReceiveOutcome] = useState<
    readonly AgentTransferResult[] | null
  >(null);

  const loadTransfers = useCallback(async () => {
    if (!controls || !owner) {
      setAvailable(false);
      setTransfers([]);
      return;
    }
    setLoading(true);
    try {
      const response = await host.list({ owner });
      setAvailable(response.available);
      setTransfers(response.transfers);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [controls, host, owner]);

  useEffect(() => {
    if (!active) return;
    void loadTransfers();
  }, [active, loadTransfers]);

  const idleAgents = useMemo(
    () => localAgents.filter((agent) => !agent.busy),
    [localAgents],
  );

  const openSendDialog = () => {
    setSelected(new Set(idleAgents.map((agent) => agent.pubkey)));
    setError(null);
    setSendOpen(true);
  };

  const toggleAgent = (pubkey: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(pubkey);
      else next.delete(pubkey);
      return next;
    });
  };

  const handleSend = async () => {
    if (!controls) return;
    const pubkeys = idleAgents
      .filter((agent) => selected.has(agent.pubkey))
      .map((agent) => agent.pubkey);
    if (pubkeys.length === 0) return;
    setSending(true);
    setError(null);
    try {
      await sendAgents(controls, host, pubkeys);
      setSendOpen(false);
      await loadTransfers();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSending(false);
    }
  };

  const handleConfirm = async () => {
    if (!controls || !confirm) return;
    setWorking(true);
    setError(null);
    try {
      switch (confirm.kind) {
        case "receive": {
          const results = await receiveTransfer(
            controls,
            host,
            confirm.transfer.transferId,
          );
          setConfirm(null);
          setReceiveOutcome(results);
          await loadTransfers();
          break;
        }
        case "cancel": {
          await cancelTransfer(controls, host, confirm.transfer.transferId);
          setConfirm(null);
          reload();
          break;
        }
        case "resume": {
          await resumeTransfer(
            controls,
            host,
            confirm.transfer.transferId,
            confirm.pubkeys,
          );
          setConfirm(null);
          reload();
          break;
        }
        case "cleanup": {
          await cleanupTransfer(
            controls,
            host,
            confirm.transfer.transferId,
            confirm.pubkeys,
          );
          setConfirm(null);
          await loadTransfers();
          break;
        }
      }
    } catch (reason) {
      setConfirm(null);
      setError(errorMessage(reason));
    } finally {
      setWorking(false);
    }
  };

  const closeReceiveOutcome = () => {
    const shouldReload =
      receiveOutcome !== null && needsReloadAfterReceive(receiveOutcome);
    setReceiveOutcome(null);
    if (shouldReload) reload();
  };

  if (!controls || !owner || !available) return null;

  const incoming = transfers.filter(
    (transfer) => transfer.direction === "incoming",
  );
  const outgoing = transfers.filter(
    (transfer) => transfer.direction === "outgoing",
  );
  const chosenCount = idleAgents.filter((agent) =>
    selected.has(agent.pubkey),
  ).length;
  const shouldReloadReceive =
    receiveOutcome !== null && needsReloadAfterReceive(receiveOutcome);

  return (
    <div className="mt-section-gap">
      <InlineHeader
        title="Move agents"
        actions={
          <Button
            type="button"
            variant="quiet"
            size="xs"
            loading={loading}
            onClick={() => void loadTransfers()}
          >
            Refresh
          </Button>
        }
      />
      <SettingsGroup>
        <PreferenceRow
          title="Send local agents to another computer"
          subtitle="Encrypts selected local agents to your Nostr identity key, pauses them here, and keeps the transfer ready for 7 days."
          trailing={
            <Button
              type="button"
              variant="subtle"
              size="sm"
              disabled={idleAgents.length === 0 || anyBusy}
              onClick={openSendDialog}
            >
              Send agents…
            </Button>
          }
          feedback={
            localAgents.length === 0
              ? "No local agents on this computer to send."
              : anyBusy
                ? "Wait until your local agents finish their current work before moving them."
                : undefined
          }
        />

        {incoming.map((transfer) => {
          const presentation = STATE_PRESENTATION[transfer.state];
          const expiry = formatExpiry(transfer.expiresAt);
          return (
            <PreferenceRow
              key={`incoming-${transfer.transferId}`}
              title={`Incoming transfer (${agentCountLabel(transfer.itemCount)})`}
              subtitle={
                expiry
                  ? `Encrypted to your identity key. Available until ${expiry}.`
                  : "Encrypted to your identity key."
              }
              trailing={
                <div className="flex items-center gap-2">
                  <Badge tone={presentation.tone}>{presentation.label}</Badge>
                  {transfer.canReceive && (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => setConfirm({ kind: "receive", transfer })}
                    >
                      Receive…
                    </Button>
                  )}
                </div>
              }
            />
          );
        })}

        {outgoing.map((transfer) => {
          const presentation = STATE_PRESENTATION[transfer.state];
          const expiry = formatExpiry(transfer.expiresAt);
          const resumable = resumableItems(transfer);
          const cleanable = cleanableItems(transfer);
          const names = transfer.items.map((item) => item.name);
          const subtitleParts = [
            summarizeNames(names, transfer.itemCount),
            expiry ? `Expires ${expiry}` : null,
          ].filter(Boolean);
          return (
            <PreferenceRow
              key={`outgoing-${transfer.transferId}`}
              title={`Outgoing transfer (${agentCountLabel(transfer.itemCount)})`}
              subtitle={subtitleParts.join(" · ")}
              trailing={
                <div className="flex items-center gap-2">
                  <Badge tone={presentation.tone}>{presentation.label}</Badge>
                  {transfer.canCancel && (
                    <Button
                      type="button"
                      variant="subtle"
                      size="sm"
                      onClick={() => setConfirm({ kind: "cancel", transfer })}
                    >
                      Cancel transfer
                    </Button>
                  )}
                  {resumable.length > 0 && (
                    <Button
                      type="button"
                      variant="subtle"
                      size="sm"
                      onClick={() =>
                        setConfirm({
                          kind: "resume",
                          transfer,
                          pubkeys: resumable.map((item) => item.pubkey),
                          names: resumable.map((item) => item.name),
                        })
                      }
                    >
                      Resume here
                    </Button>
                  )}
                  {cleanable.length > 0 && (
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      onClick={() =>
                        setConfirm({
                          kind: "cleanup",
                          transfer,
                          pubkeys: cleanable.map((item) => item.pubkey),
                          names: cleanable.map((item) => item.name),
                        })
                      }
                    >
                      Remove from this computer
                    </Button>
                  )}
                </div>
              }
            />
          );
        })}
      </SettingsGroup>

      <Dialog
        open={sendOpen}
        onOpenChange={(open) => {
          if (!sending) setSendOpen(open);
        }}
        title="Send local agents"
        description="Selected agents pause on this computer and upload encrypted to your Nostr identity key. All of each agent's communities move together. Workspaces, provider credentials, and environment secrets stay on this computer."
        actions={
          <>
            <Button
              type="button"
              variant="subtle"
              disabled={sending}
              onClick={() => setSendOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={sending}
              disabled={chosenCount === 0 || anyBusy}
              onClick={() => void handleSend()}
            >
              Pause and send
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2">
          {localAgents.map((agent) => {
            const communityNote =
              agent.relays.length > 1
                ? `${agent.relays.length} communities`
                : "1 community";
            const description = agent.busy
              ? `${communityNote} · Finish current work before moving`
              : communityNote;
            return (
              <Checkbox
                key={agent.pubkey}
                label={agent.name}
                description={description}
                disabled={agent.busy || sending}
                checked={!agent.busy && selected.has(agent.pubkey)}
                onCheckedChange={(checked) =>
                  toggleAgent(agent.pubkey, checked === true)
                }
              />
            );
          })}
        </div>
      </Dialog>

      {confirm?.kind === "receive" && (
        <AlertDialog
          title="Receive agents on this computer?"
          description={`Buzz will download and decrypt ${agentCountLabel(confirm.transfer.itemCount)}, install missing agents, and repair missing local keys without overwriting agents already working here.`}
          pending={working}
          onClose={() => setConfirm(null)}
          actions={
            <>
              <Button
                type="button"
                variant="subtle"
                disabled={working}
                onClick={() => setConfirm(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                loading={working}
                onClick={() => void handleConfirm()}
              >
                Receive agents
              </Button>
            </>
          }
        />
      )}

      {confirm?.kind === "cancel" && (
        <AlertDialog
          title="Cancel transfer and resume here?"
          description={
            confirm.transfer.state === "CLAIM_EXPIRED"
              ? "The other computer's claim expired before completing. Confirming cancel deletes the transfer and restores these paused agents here, then reloads Buzz."
              : "Canceling deletes the encrypted transfer so another computer can't receive it, restores the paused agents on this computer, and reloads Buzz."
          }
          pending={working}
          onClose={() => setConfirm(null)}
          actions={
            <>
              <Button
                type="button"
                variant="subtle"
                disabled={working}
                onClick={() => setConfirm(null)}
              >
                Keep paused
              </Button>
              <Button
                type="button"
                variant="primary"
                loading={working}
                onClick={() => void handleConfirm()}
              >
                Cancel transfer
              </Button>
            </>
          }
        />
      )}

      {confirm?.kind === "resume" && (
        <AlertDialog
          title="Resume paused agents here?"
          description={`Buzz will restore ${summarizeNames(confirm.names, confirm.pubkeys.length)} on this computer and reload so they can run here again.`}
          pending={working}
          onClose={() => setConfirm(null)}
          actions={
            <>
              <Button
                type="button"
                variant="subtle"
                disabled={working}
                onClick={() => setConfirm(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                loading={working}
                onClick={() => void handleConfirm()}
              >
                Resume here
              </Button>
            </>
          }
        />
      )}

      {confirm?.kind === "cleanup" && (
        <AlertDialog
          title="Remove moved agents from this computer?"
          description={`This deletes the local copy, local key, local sign-in grant, and agent-specific environment variables for ${summarizeNames(confirm.names, confirm.pubkeys.length)} on this computer only. Your agents stay in their communities on the new computer. Test each agent there before removing them here.`}
          pending={working}
          onClose={() => setConfirm(null)}
          actions={
            <>
              <Button
                type="button"
                variant="subtle"
                disabled={working}
                onClick={() => setConfirm(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                loading={working}
                onClick={() => void handleConfirm()}
              >
                Remove from this computer
              </Button>
            </>
          }
        />
      )}

      {receiveOutcome && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) closeReceiveOutcome();
          }}
          title="Transfer results"
          description={
            shouldReloadReceive
              ? "Reload Buzz so the installed agents load cleanly before starting. Review folders, harness sign-ins, and any agents that need relinking."
              : "No new agent keys were installed on this computer."
          }
          actions={
            <Button
              type="button"
              variant="primary"
              onClick={closeReceiveOutcome}
            >
              {shouldReloadReceive ? "Reload Buzz" : "Done"}
            </Button>
          }
        >
          <SettingsGroup>
            {receiveOutcome.map((result) => {
              const presentation = RESULT_PRESENTATION[result.status];
              return (
                <PreferenceRow
                  key={result.pubkey}
                  title={result.name}
                  subtitle={result.message}
                  trailing={
                    <Badge tone={presentation.tone}>{presentation.label}</Badge>
                  }
                />
              );
            })}
          </SettingsGroup>
        </Dialog>
      )}

      {active && error && (
        <ToastNotice title="Agent transfer didn’t finish" description={error}>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setError(null);
              void loadTransfers();
            }}
          >
            Try again
          </Button>
        </ToastNotice>
      )}
    </div>
  );
}
