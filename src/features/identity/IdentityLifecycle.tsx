import { useEffect, useMemo, useRef, useState } from "react";
import {
  waitForSignInSnapshot,
  type FederatedIdentity,
} from "../federated-identity/service";
import { useSession } from "./LinkedKeyCheck";
import {
  identityActions,
  IdentityActionError,
  identitySignInError,
  LocalAgentRelinkError,
  type IdentityAccountState,
  type RelinkCandidate,
} from "./identity-actions";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { SettingsGroup } from "../../shared/design-system/ui/SettingsGroup";
import { PreferenceRow } from "../../shared/design-system/ui/PreferenceRow";
import { publicKeyLabels } from "../../shared/identity/public-key";

/** Account actions never remove the private key from this device. Approvals are explicit and local only. */
export function IdentityLifecycle({
  federated,
  viewer,
}: {
  federated: FederatedIdentity;
  viewer: string;
}) {
  const session = useSession(federated);
  const scope = useMemo(
    () => ({
      federated,
      viewer,
      active: true,
      operation: null as AbortController | null,
    }),
    [federated, viewer],
  );
  useEffect(() => {
    scope.active = true;
    return () => {
      scope.active = false;
      scope.operation?.abort();
    };
  }, [scope]);
  const [account, setAccount] = useState<{
    scope: object;
    revision: string;
    state: IdentityAccountState;
  }>();
  const [agents, setAgents] = useState<readonly RelinkCandidate[]>([]);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [confirm, setConfirm] = useState<"unpair" | "retire">();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [needsFreshSignIn, setNeedsFreshSignIn] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const read = useRef(0);
  const available =
    session?.status === "signed-in" &&
    !session.deviceBound &&
    federated.apiAvailable;
  // A renewed session reads capabilities again. Earlier reads cannot overwrite a later mutation/read.
  useEffect(() => {
    void refresh;
    const revision = session?.revision;
    const id = ++read.current;
    if (!available || !revision) return;
    let active = true;
    const actions = identityActions(federated, viewer, {
      current: () =>
        active && scope.active && federated.snapshot().revision === revision,
    });
    void actions
      .state()
      .then(async (state) => {
        if (!active || id !== read.current) return;
        setAccount({ scope, revision, state });
        setSelected([]);
        setAgents([]);
        if (
          state.identity?.pubkey_hex === viewer &&
          state.latest_repair_id &&
          state.capabilities?.can_reconsent_local_agents
        ) {
          try {
            const local = await actions.candidates();
            if (active && id === read.current) setAgents(local);
          } catch {
            if (active && id === read.current)
              setError(
                "Could not check local agents. Choose Check local agents to retry.",
              );
          }
        }
      })
      .catch(() => {
        // A capabilities refusal hides the actions, not the rest of Identity settings.
        if (active && id === read.current) setAccount(undefined);
      });
    return () => {
      active = false;
    };
  }, [available, federated, viewer, scope, session?.revision, refresh]);
  const state =
    account?.scope === scope &&
    account.revision === session?.revision &&
    available
      ? account.state
      : undefined;
  const caps = state?.capabilities;
  const paired = state?.identity?.pubkey_hex === viewer;
  async function run(
    operation: "unpair" | "repair" | "retire" | "relink" | "authenticate",
  ) {
    if (pending.current) return;
    pending.current = true;
    read.current++;
    setBusy(true);
    setConfirm(undefined);
    setMessage(undefined);
    setError(undefined);
    setNeedsFreshSignIn(false);
    const controller = new AbortController();
    scope.operation = controller;
    const actions = identityActions(federated, viewer, {
      signal: controller.signal,
      current: () => scope.active,
    });
    try {
      if (operation === "authenticate") {
        const before = federated.snapshot();
        const renewed = await federated
          .signIn({ forceLogin: true })
          .catch((error: unknown) => {
            throw identitySignInError(error);
          });
        if (
          renewed.status !== "signed-in" ||
          renewed.revision === before.revision ||
          renewed.authority?.id !== before.authority?.id
        )
          throw new Error("Sign-in did not complete. Try again.");
        await waitForSignInSnapshot(
          federated,
          renewed,
          [before.revision],
          controller.signal,
        );
        if (!scope.active || controller.signal.aborted)
          throw new Error("Identity action canceled. Start again.");
      } else if (operation === "relink") {
        if (!state?.latest_repair_id)
          throw new Error("Check the account and choose agents again.");
        await actions.relink(state.latest_repair_id, selected);
      } else await actions[operation]();
      if (scope.active)
        setMessage(
          operation === "unpair"
            ? "Identity unpaired. The key stays on this device. You can re-pair it after communities finish disconnecting."
            : operation === "repair"
              ? "Identity re-paired. Approve local agents below to reconnect them."
              : operation === "retire"
                ? "Identity permanently retired. This key can never be paired again."
                : operation === "authenticate"
                  ? "Signed in again. Review the current account and choose Unpair identity again."
                  : "Approved local agents have been relinked.",
        );
    } catch (reason) {
      if (scope.active) {
        setNeedsFreshSignIn(
          reason instanceof IdentityActionError &&
            reason.status === 401 &&
            reason.code === "fresh_authentication_required",
        );
        let message =
          reason instanceof Error
            ? reason.message
            : "Could not complete the identity action.";
        if (reason instanceof LocalAgentRelinkError) {
          const labels = publicKeyLabels(
            reason.failures.map((failure) => failure.pubkey),
          );
          const details = reason.failures.map(({ pubkey, message }) => {
            const name =
              agents.find((agent) => agent.pubkey === pubkey)?.name ||
              "Local agent";
            return `${name} · ${labels.get(pubkey)}: ${message}`;
          });
          message = `${message} ${details.join(" ")}`;
        }
        setError(message);
      }
    } finally {
      if (scope.operation === controller) scope.operation = null;
      pending.current = false;
      if (scope.active) {
        setBusy(false);
        setRefresh((value) => value + 1);
      }
    }
  }
  const signingIn =
    busy && (session?.status === "signing-in" || session?.renewing === true);
  if ((!available && !signingIn) || (!caps && !busy && !message && !error))
    return null;
  const labels = publicKeyLabels(agents.map((agent) => agent.pubkey));
  return (
    <section aria-label="Account identity">
      <SettingsGroup>
        {paired && caps?.can_repair_identity && (
          <PreferenceRow
            title="Unpair identity"
            subtitle="Disconnect from communities without deleting this device’s key. Re-pairing is possible after a waiting period. Local agents need your approval to reconnect; hosted agents are kept."
            accessibleTitle="Unpair identity"
            disabled={busy}
            aria-haspopup="dialog"
            onClick={() => setConfirm("unpair")}
          />
        )}
        {state && !state.identity && caps?.can_repair_identity && (
          <PreferenceRow
            title="Re-pair identity"
            subtitle="Reconnect this device’s previously unpaired key with a fresh browser sign-in. A permanently retired key cannot be re-paired."
            accessibleTitle="Re-pair identity"
            disabled={busy}
            onClick={() => void run("repair")}
          />
        )}
        {paired && caps?.can_permanently_retire_identity && (
          <PreferenceRow
            title="Permanently retire identity"
            subtitle="Irreversible. This key can never be paired again, even by support."
            accessibleTitle="Permanently retire identity"
            tone="danger"
            disabled={busy}
            aria-haspopup="dialog"
            onClick={() => setConfirm("retire")}
          />
        )}
        {paired &&
          state?.latest_repair_id &&
          caps?.can_reconsent_local_agents && (
            <div className="grid gap-3">
              <p className="text-body-sm">
                Relink local agents: choose the agents you approve to reconnect.
                No agent is selected automatically.
              </p>
              <Button
                disabled={busy}
                onClick={() => {
                  setError(undefined);
                  setRefresh((value) => value + 1);
                }}
              >
                Check local agents
              </Button>
              {agents.length === 0 && (
                <p className="text-body-sm">
                  No local agents found for this account on this device.
                </p>
              )}
              {agents.map((agent) => (
                <Checkbox
                  key={agent.pubkey}
                  disabled={busy}
                  label={`${agent.name || "Local agent"} · ${labels.get(agent.pubkey)}${agent.stopped ? " · Disconnected" : ""}`}
                  checked={selected.includes(agent.pubkey)}
                  onCheckedChange={(checked) =>
                    setSelected((before) =>
                      checked
                        ? [...before, agent.pubkey]
                        : before.filter((key) => key !== agent.pubkey),
                    )
                  }
                />
              ))}
              {agents.length > 0 && (
                <Button
                  disabled={
                    busy || selected.length === 0 || selected.length > 20
                  }
                  onClick={() => void run("relink")}
                >
                  Relink local agents
                </Button>
              )}
            </div>
          )}
        {signingIn ? (
          <div role="status">
            <p>
              Finish sign-in in your browser. Buzz will check it before
              continuing.
            </p>
            <Button
              variant="subtle"
              onClick={() => {
                scope.operation?.abort();
                void federated.cancelSignIn().catch(() => {});
              }}
            >
              Cancel sign-in
            </Button>
          </div>
        ) : busy ? (
          <p role="status">Completing identity action…</p>
        ) : null}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
        {needsFreshSignIn && (
          <Button disabled={busy} onClick={() => void run("authenticate")}>
            Sign in again
          </Button>
        )}
        {confirm && (
          <AlertDialog
            title={
              confirm === "unpair"
                ? "Unpair this identity?"
                : "Permanently retire this identity?"
            }
            description={
              confirm === "unpair"
                ? "You will lose community access until you re-pair. Local agents will be disconnected and need your explicit approval after re-pairing. Your key stays on this device. Hosted agents are kept."
                : "This is irreversible. This identity will lose community access and can never be paired again. Local agents will be revoked. A fresh browser sign-in is required before retirement."
            }
            onClose={() => setConfirm(undefined)}
            actions={
              <>
                <Button onClick={() => setConfirm(undefined)}>Cancel</Button>
                <Button
                  variant="destructive"
                  onClick={() =>
                    void run(confirm === "unpair" ? "unpair" : "retire")
                  }
                >
                  {confirm === "unpair"
                    ? "Unpair identity"
                    : "Permanently retire"}
                </Button>
              </>
            }
          />
        )}
      </SettingsGroup>
    </section>
  );
}
