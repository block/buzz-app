import { useEffect, useState, type RefObject } from "react";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { formatPublicKey } from "../../shared/identity/public-key";
import { PrivateKey } from "./PrivateKey";
import { signOutFailure } from "./SignOut";
import type { Identity } from "./service";
import { prepareProfileExit, type ExitAction } from "./sign-in-requests";

export type { ExitAction };

export function ProfileSignOut({
  action,
  identity,
  viewer,
  onClose,
  finalFocus,
}: {
  action: ExitAction;
  identity: Identity;
  viewer: string;
  onClose(): void;
  finalFocus: RefObject<HTMLButtonElement | null>;
}) {
  const [backedUp, setBackedUp] = useState<boolean>();
  const [saved, setSaved] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    identity
      .backedUp(viewer)
      .catch(() => false)
      .then((ok) => {
        if (current) setBackedUp(ok);
      });
    return () => {
      current = false;
    };
  }, [identity, viewer]);

  const switching = action === "switch";
  const recoverable = backedUp || saved;
  async function confirm() {
    if (pending || !recoverable || !confirmed) return;
    setPending(true);
    setError("");
    let withdraw: (() => void) | undefined;
    try {
      withdraw = prepareProfileExit(action);
      await identity.signOut({
        wipe: false,
        removeAgents: false,
        forceLogin: true,
      });
    } catch (reason) {
      withdraw?.();
      setError(signOutFailure(reason));
      setPending(false);
    }
  }
  return (
    <AlertDialog
      title={switching ? "Switch account?" : "Sign out of Buzz?"}
      description={`Buzz will remove the private key for ${formatPublicKey(viewer, 8)} from this device, sign you out of all communities and restart. ${switching ? "Then choose another account or enter its private key." : "You’ll need a backup or a saved key to sign back in."}`}
      onClose={onClose}
      finalFocus={finalFocus}
      pending={pending}
      actions={
        <>
          <Button type="button" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!recoverable || !confirmed || pending}
            onClick={() => void confirm()}
          >
            {switching ? "Switch account" : "Sign out"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {backedUp === undefined ? (
          <p role="status">Checking your backup…</p>
        ) : backedUp ? (
          <p>
            This device previously backed up your key. Make sure you can still
            access that backup or have a separate copy.
          </p>
        ) : (
          <>
            <p>
              Buzz can’t confirm a backup. Save your key somewhere safe first.
              Without it you’ll permanently lose access to this ID.
            </p>
            {!pending && (
              <PrivateKey
                identity={identity}
                onInteraction={() => setSaved(true)}
              />
            )}
          </>
        )}
        <Checkbox
          label={
            backedUp
              ? "I can restore this Buzz ID"
              : "I have saved my private key"
          }
          checked={confirmed}
          disabled={!recoverable || pending}
          onCheckedChange={setConfirmed}
        />
        <p className="text-body-sm text-muted">
          Local data and settings stay on this device. Your browser and other
          devices may still be signed in.
        </p>
        {error && <p role="alert">{error}</p>}
      </div>
    </AlertDialog>
  );
}
