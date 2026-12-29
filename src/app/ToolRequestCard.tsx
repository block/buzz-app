import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AgentsService } from "../features/agents/service";
import {
  NOTE_MAX,
  requestHash,
  type ToolRequest,
  toolRequestExpired,
  visible,
} from "../features/agents/tool-requests";
import type { ChannelMessage } from "../features/relay/contracts";
import { Button } from "../shared/design-system/ui/Button";
import { Input } from "../shared/design-system/ui/Input";
import styles from "./ToolRequestCard.module.css";

export type ToolRequestReview = ReturnType<AgentsService["toolRequestReview"]>;

const pretty = (saved: string) => {
  try {
    return JSON.stringify(JSON.parse(saved), null, 2);
  } catch {
    return saved;
  }
};

/** How an answered request reads. */
function outcomeOf(request: ToolRequest) {
  if (request.state === "denied") return "You answered No. It was not run.";
  if (request.state === "changed")
    return `You asked for a change. It was not run. Your note: ${request.note ?? ""}`;
  const outcome = request.outcome;
  if (!outcome) return "Running…";
  if (outcome.status === "done") return "You answered Yes. It ran once.";
  if (outcome.status === "failed")
    return `You answered Yes, and it failed: ${outcome.error}`;
  return "You answered Yes, but the call was cut off before it answered. It may or may not have happened, and it is not run again.";
}

/** An agent's tool call that waits for its owner, in the conversation it
 * asked from. It shows the call this device saved, never the message's own
 * words, and is the only place the call can be answered. */
export function ToolRequestCard({
  message,
  review,
}: {
  message: ChannelMessage;
  review: ToolRequestReview;
}) {
  const id = message.toolRequest?.id ?? "";
  const held = useSyncExternalStore(review.subscribe, () => review.get(id));
  // Changes apart from the request, as when its agent finishes starting.
  const blocked = useSyncExternalStore(review.subscribe, () =>
    !held || held.state === "pending" ? review.blocked(held) : undefined,
  );
  const [working, setWorking] = useState(false);
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const status = useRef<HTMLSpanElement>(null);
  const answered = useRef(false);
  // Another program that runs this machine's agents may have saved it.
  useEffect(() => {
    if (!review.get(id)) void review.refresh().catch(() => {});
  }, [review, id]);
  // Answering removes the button that had focus; the outcome replaces it.
  useEffect(() => {
    if (!answered.current || held?.state === "pending") return;
    answered.current = false;
    status.current?.focus();
  });
  // Anyone can write the tag; only the agent that asked can claim the request.
  const request =
    held?.pubkey === (message.signerId ?? message.authorId) ? held : undefined;
  if (!request)
    return (
      <section aria-label="Tool request" className={styles.card}>
        <div className={styles.text}>
          <span>{message.content}</span>
          <span className="text-secondary">
            {(!held && blocked) || "This request is not on this device"}.
          </span>
        </div>
      </section>
    );
  const act = async (answer: () => Promise<unknown>) => {
    setWorking(true);
    setError(undefined);
    answered.current = true;
    try {
      await answer();
      setChanging(false);
    } catch (failure) {
      answered.current = false;
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setWorking(false);
    }
  };
  const open = request.state === "pending";
  const expired = toolRequestExpired(request, Date.now());
  return (
    <section
      aria-label={`Tool request: ${request.question}`}
      className={styles.card}
    >
      <div className={styles.text}>
        <strong>{request.question}</strong>
        {request.summary && <span>{request.summary}</span>}
        <span className="text-secondary">
          {visible(request.name)} asks to run {request.tool} with:
        </span>
      </div>
      <pre className={styles.arguments}>
        {visible(pretty(request.arguments))}
      </pre>
      {open && !expired ? (
        <>
          <div className={styles.actions}>
            <Button
              size="sm"
              variant="prominent"
              disabled={working || !!blocked}
              aria-label={`Yes: ${request.question}`}
              onClick={() =>
                void act(() => review.approve(request.id, requestHash(request)))
              }
            >
              Yes
            </Button>
            <Button
              size="sm"
              variant="subtle"
              disabled={working}
              aria-label={`No: ${request.question}`}
              onClick={() =>
                void act(() => review.answer(request.id, "denied"))
              }
            >
              No
            </Button>
            <Button
              size="sm"
              variant="subtle"
              disabled={working}
              aria-expanded={changing}
              aria-label={`Change: ${request.question}`}
              onClick={() => setChanging((value) => !value)}
            >
              Change
            </Button>
          </div>
          {changing && (
            <form
              className={styles.actions}
              onSubmit={(event) => {
                event.preventDefault();
                void act(() => review.answer(request.id, "changed", note));
              }}
            >
              <Input
                controlSize="sm"
                aria-label="What should change"
                placeholder="What should change"
                maxLength={NOTE_MAX}
                value={note}
                onValueChange={setNote}
                autoFocus
              />
              <Button
                size="sm"
                type="submit"
                disabled={working || !note.trim()}
              >
                Send
              </Button>
            </form>
          )}
          {blocked && <span className="text-secondary">{blocked}.</span>}
          {error && <span role="alert">{error}</span>}
        </>
      ) : (
        <span
          ref={status}
          tabIndex={-1}
          role="status"
          className="text-secondary"
        >
          {open
            ? "This request has expired. It was not run."
            : outcomeOf(request)}
        </span>
      )}
    </section>
  );
}
