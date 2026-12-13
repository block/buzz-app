import { useRef, useState } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import type { ActionFailure } from "./user-actions";
import styles from "./Webhooks.module.css";

/** Resolves to a failure, or to nothing once the action is applied. `false`
 * means the click was refused before anything was sent. */
export type RunAction = () => Promise<ActionFailure | undefined> | false;

export function ActionButton({
  label,
  run,
}: {
  label: string;
  run?: RunAction | undefined;
}) {
  const [state, setState] = useState<"idle" | "pending" | "done">("idle");
  const [error, setError] = useState<ActionFailure>();
  const locked = useRef(false);

  async function activate() {
    if (!run || locked.current) return;
    const request = run();
    if (!request) return;
    locked.current = true;
    setState("pending");
    setError(undefined);
    const failure = await request.catch(
      (): ActionFailure => ({
        message: "Couldn't reach the sign-in server. Try again.",
      }),
    );
    if (failure) {
      locked.current = false;
      setState("idle");
      setError(failure);
    } else setState("done");
  }

  const status = !run
    ? "Needs Buzz desktop."
    : state === "pending"
      ? "Applying action…"
      : state === "done"
        ? "Action applied."
        : error?.message;
  return (
    <div className={styles.actionItem}>
      <Button
        variant="outline-subtle"
        size="sm"
        disabled={!run || state !== "idle"}
        aria-busy={state === "pending"}
        onClick={() => void activate()}
      >
        {label}
      </Button>
      <span
        role="status"
        className={styles.actionStatus}
        data-error={error ? "" : undefined}
      >
        {error?.connectionUrl ? (
          <a
            href={error.connectionUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {status}
          </a>
        ) : (
          status
        )}
      </span>
    </div>
  );
}
