// Where an agent runs, by its record on the relay, and moving it here.
import { useRef, useState } from "react";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Button } from "../../shared/design-system/ui/Button";
import { ContentCardSection } from "../../shared/design-system/ui/ContentCard";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { readView, writeView } from "../../shared/view-state";
import type { AgentMoves, MoveCheck } from "./agent-moves";
import type { Agent, Agents } from "./service";

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Where an agent that isn't set up on this computer runs; undefined when no
 * record says. */
export function runsOn(agents: Pick<Agents, "moves">, agent: Agent) {
  const record = agents.moves?.record(agent.pubkey);
  if (record?.state === "elsewhere")
    return `Runs on ${record.computer ?? "another computer"}`;
  // Its key was removed here, and no other computer has taken it since.
  return record?.state === "here" ? "Not set up on this computer" : undefined;
}

/** What to do with an agent that runs on another computer. */
export function AgentElsewhere({
  moves,
  agent,
}: {
  moves: AgentMoves;
  agent: Agent;
}) {
  const record = moves.record(agent.pubkey);
  if (!record) return null;
  const gone = record.state === "here";
  return (
    <>
      <p className="m-0 text-body-sm text-secondary">
        {gone
          ? "Its key was removed from this computer. Move it here to set it up again."
          : "Open Agents on that computer to change or delete it, or move it here."}
      </p>
      <div className="flex flex-wrap gap-2">
        <MoveHere moves={moves} agent={agent} />
        {record.kept && <RemoveKey moves={moves} agent={agent} />}
      </div>
    </>
  );
}

function MoveHere({ moves, agent }: { moves: AgentMoves; agent: Agent }) {
  const notify = useToastNotification();
  const cancel = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [check, setCheck] = useState<MoveCheck>();
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  // An answer for a dialog closed since is dropped.
  const asked = useRef(0);
  const look = async () => {
    const ask = ++asked.current;
    setCheck(undefined);
    setError("");
    try {
      const next = await moves.check(agent.pubkey);
      if (ask === asked.current) setCheck(next);
    } catch (reason) {
      if (ask === asked.current) setError(message(reason));
    }
  };
  const begin = () => {
    setOpen(true);
    setChanged(false);
    void look();
  };
  const close = () => {
    asked.current++;
    setOpen(false);
  };
  const move = async () => {
    if (!check) return;
    setMoving(true);
    setError("");
    setChanged(false);
    try {
      if ((await moves.moveHere(agent.pubkey, check.revision)) === "here") {
        setOpen(false);
        notify(`${agent.name} runs on this computer now.`, "success");
      } else {
        setChanged(true);
        await look();
      }
    } catch (reason) {
      setError(message(reason));
    } finally {
      setMoving(false);
    }
  };
  const checking = !check && !error;
  return (
    <>
      <Button variant="primary" onClick={begin}>
        Move here
      </Button>
      <Dialog
        size="compact"
        open={open}
        initialFocus={cancel}
        onOpenChange={(next) => !next && close()}
        title={`Move ${agent.name} to this computer?`}
        description={
          moves.record(agent.pubkey)?.state === "here"
            ? "It runs here from now on."
            : `It finishes its current work on ${check?.computer ?? "the other computer"}, then runs only here.`
        }
        preventClose={moving}
        actions={
          <>
            <Button ref={cancel} onClick={close} disabled={moving}>
              Cancel
            </Button>
            {error && !check ? (
              <Button variant="primary" onClick={() => void look()}>
                Try again
              </Button>
            ) : (
              <Button
                variant="primary"
                loading={moving || checking}
                disabled={!!check?.blocked}
                onClick={() => void move()}
              >
                Move here
              </Button>
            )}
          </>
        }
      >
        <div className="flex flex-col gap-3 text-body-sm text-secondary">
          {changed && (
            <p role="status" className="m-0">
              This agent changed on another computer, so it wasn&apos;t moved.
              Check where it runs now, then try again.
            </p>
          )}
          {check?.blocked ? (
            <p role="alert" className="m-0 text-danger">
              {check.blocked}
            </p>
          ) : (
            <p className="m-0">
              API keys and other secrets, folder access and provider sign-ins
              stay behind. Set up the ones it needs again here.
            </p>
          )}
          {check && !check.blocked && check.attentionStays && (
            <p className="m-0">
              Its watches and timers may be saved only on {check.computer}. They
              won&apos;t come with it, and may be lost for good.
            </p>
          )}
          {error && (
            <p role="alert" className="m-0 text-danger">
              {error}
            </p>
          )}
        </div>
      </Dialog>
    </>
  );
}

/** Deletes the key an agent left here when it moved away. */
function RemoveKey({ moves, agent }: { moves: AgentMoves; agent: Agent }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const remove = async () => {
    setRemoving(true);
    setError("");
    try {
      await moves.forget(agent.pubkey);
      setConfirming(false);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setRemoving(false);
    }
  };
  return (
    <>
      <Button variant="ghost" onClick={() => setConfirming(true)}>
        Remove from this device
      </Button>
      {confirming && (
        <AlertDialog
          title={`Remove ${agent.name} from this device?`}
          description="Deletes the copy of its key this computer kept when it moved. It keeps running on the other computer, and you can still move it back."
          initialFocus={cancel}
          pending={removing}
          onClose={() => setConfirming(false)}
          actions={
            <>
              <Button
                ref={cancel}
                disabled={removing}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                loading={removing}
                onClick={() => void remove()}
              >
                Remove
              </Button>
            </>
          }
        >
          {error && (
            <p role="alert" className="m-0 text-body-sm text-danger">
              {error}
            </p>
          )}
        </AlertDialog>
      )}
    </>
  );
}

const noticeKey = "agent-keys-on-relay:dismissed";

/** Says once that agents' keys are on the relay, where the owner first has
 * one there. */
export function AgentKeysNotice({
  moves,
  agents,
  viewer,
}: {
  moves: AgentMoves | undefined;
  agents: readonly Agent[];
  viewer: string | undefined;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (
    dismissed ||
    !viewer ||
    !agents.some(({ pubkey }) => moves?.record(pubkey)?.state === "here") ||
    readView<unknown>(viewer, noticeKey, false) === true
  )
    return null;
  return (
    <ContentCardSection aria-label="Agent keys">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 min-w-0 flex-1 basis-64 text-body-sm text-secondary">
          Buzz now saves your agents&apos; keys on this community&apos;s relay,
          encrypted so only you can open them. To move an agent to another of
          your computers, open Agents there.
        </p>
        <Button
          size="compact"
          onClick={() => {
            writeView(viewer, noticeKey, true);
            setDismissed(true);
          }}
        >
          Got it
        </Button>
      </div>
    </ContentCardSection>
  );
}
