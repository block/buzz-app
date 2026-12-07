import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { meet, message } from "./api";

type State =
  | { kind: "loading" }
  | { kind: "connected" | "disconnected" }
  | { kind: "connecting" }
  | { kind: "unavailable"; reason: string };

/** Settings → Google Meet: connect or remove this computer's Google account. */
export function MeetSettings() {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [error, setError] = useState<string>();
  // Replies can arrive out of order (a credential-store prompt can hold one
  // back); only the newest request may set the state.
  const latest = useRef(0);
  const canceled = useRef(false);
  const show = useCallback((next: State) => {
    latest.current += 1;
    setState(next);
  }, []);
  const refresh = useCallback(() => {
    const request = ++latest.current;
    const settle = (next: State) => {
      if (request === latest.current) setState(next);
    };
    meet.status().then(
      ({ connected, connecting }) =>
        settle({
          kind: connecting
            ? "connecting"
            : connected
              ? "connected"
              : "disconnected",
        }),
      (cause) => settle({ kind: "unavailable", reason: message(cause) }),
    );
  }, []);
  useEffect(refresh, [refresh]);
  // A sign-in started from a conversation's button ends without this card
  // hearing about it, so check again while one is in progress.
  const connecting = state.kind === "connecting";
  useEffect(() => {
    if (!connecting) return;
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [connecting, refresh]);

  async function connect() {
    setError(undefined);
    canceled.current = false;
    show({ kind: "connecting" });
    try {
      await meet.connect();
    } catch (cause) {
      // Canceling here is not a failure worth an alert.
      if (!canceled.current) setError(message(cause));
    }
    refresh();
  }
  async function cancel() {
    setError(undefined);
    canceled.current = true;
    try {
      await meet.cancel();
    } catch (cause) {
      setError(message(cause));
    }
    refresh();
  }
  async function disconnect() {
    setError(undefined);
    try {
      await meet.disconnect();
    } catch (cause) {
      setError(message(cause));
    }
    refresh();
  }

  return (
    <section style={{ display: "grid", gap: "var(--space-3)" }}>
      <p>
        Start a Google Meet from any conversation with the camera button in its
        header, and Buzz posts the join link there. The Google account you
        connect is used for every Buzz profile on this computer’s user account.
      </p>
      {state.kind === "unavailable" ? (
        <p role="status">{state.reason}</p>
      ) : (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--space-3)",
            flexWrap: "wrap",
          }}
        >
          <span role="status">
            {state.kind === "loading"
              ? "Checking…"
              : state.kind === "connected"
                ? "Google account connected."
                : state.kind === "connecting"
                  ? "Waiting for Google sign-in in your browser…"
                  : "Not connected."}
          </span>
          {state.kind === "connected" && (
            <Button onClick={() => void disconnect()}>Disconnect</Button>
          )}
          {state.kind === "disconnected" && (
            <Button variant="primary" onClick={() => void connect()}>
              Connect Google account
            </Button>
          )}
          {state.kind === "connecting" && (
            <Button onClick={() => void cancel()}>Cancel</Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" style={{ color: "var(--text-danger)" }}>
          {error}
        </p>
      )}
    </section>
  );
}
