import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import type {
  BackfillAction,
  BackfillControlDto,
  BackfillDto,
  BackfillState,
  StaffOutcome,
  StaffRequest,
} from "../../features/relay-staff/contract";
import { describe, useRead, useSession, useWrite } from "./session";
import { absoluteTime, Loaded, Row, time } from "./ui";

type Control = Extract<StaffRequest, { route: "controlBackfill" }>;

/**
 * The actions the relay applies from each state (docs/data-backfills.md).
 * Validate also needs a started row: one with no bound has nothing to check.
 */
const ACTIONS: Record<BackfillState, BackfillAction[]> = {
  pending: ["start"],
  running: ["pause", "validate"],
  validating: ["pause", "validate"],
  paused: ["resume", "validate"],
  blocked: ["retry", "validate"],
  failed: ["retry", "validate"],
  completed: ["validate"],
};
const LABELS: Record<BackfillAction, string> = {
  start: "Start",
  pause: "Pause",
  resume: "Resume",
  retry: "Retry",
  validate: "Validate",
};
const TONES: Record<
  BackfillState,
  "neutral" | "success" | "warning" | "danger"
> = {
  pending: "neutral",
  running: "neutral",
  validating: "neutral",
  paused: "warning",
  blocked: "warning",
  failed: "danger",
  completed: "success",
};
const OUTCOMES: Record<BackfillControlDto["outcome"], string> = {
  applied: "done",
  unchanged: "already in that state",
  failed: "the start failed",
  success: "validation passed",
  failure: "validation failed",
  current_state: "no validation result",
};
/** Start and Validate run the definition, which another build may lack. */
const NEEDS_BUILD = new Set<BackfillAction>(["start", "validate"]);
const NOT_IN_BUILD = "This relay's build does not include this backfill";

/**
 * Deployment-wide data backfills: state and progress as PostgreSQL holds
 * them, with the lifecycle actions. Every action carries a fresh request
 * ID; an unconfirmed one is resent with the same ID, which replays the
 * relay's recorded outcome.
 */
export function Backfills() {
  const { context, canMutate } = useSession();
  const [list, reload] = useRead({ route: "listBackfills" }, [context]);
  const write = useWrite<Control>("backfills", () => reload());
  const [starting, setStarting] = useState<string | null>(null);
  const locked = write.busy || write.frozen !== null;
  // A refresh that shows the held validation's verdict ends it.
  const { frozen, busy, release } = write;
  const held = frozen?.action === "validate" && !busy ? frozen : null;
  const verdict =
    held !== null &&
    list.state === "ok" &&
    list.value.backfills.some(
      ({ diagnosticValidation: check }) =>
        check?.requestId === held.requestId &&
        check.outcome !== "current_state",
    );
  useEffect(() => {
    if (verdict && held) release(held.requestId);
  }, [verdict, held, release]);
  const run = (id: string, action: BackfillAction) =>
    write.run({
      route: "controlBackfill",
      id,
      action,
      requestId: crypto.randomUUID(),
    });

  // The last action and its recovery stay visible when the list fails.
  return (
    <div className="flex flex-col gap-4">
      <LastControl write={write} />
      <Loaded
        read={list}
        onRetry={reload}
        unsupportedText="This relay doesn't support backfills yet."
      >
        {({ backfills }) => (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <p className="flex-1 text-body-sm text-secondary">
                Progress counts only committed work. A backfill has no known
                total.
              </p>
              <Button size="sm" variant="ghost" onClick={reload}>
                Refresh
              </Button>
            </div>
            {backfills.length === 0 ? (
              <p className="text-body-sm text-secondary">
                No backfills are registered.
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {backfills.map((backfill) => (
                  <Backfill key={backfill.id} backfill={backfill}>
                    {canMutate &&
                      actions(backfill).map((action) => {
                        const missing =
                          NEEDS_BUILD.has(action) && !backfill.inBuild;
                        const loading =
                          write.busy &&
                          write.frozen?.id === backfill.id &&
                          write.frozen.action === action;
                        return (
                          <Button
                            key={action}
                            size="sm"
                            variant="ghost"
                            aria-label={`${LABELS[action]} ${backfill.id}`}
                            title={missing ? NOT_IN_BUILD : undefined}
                            // The loading button keeps focus; a missing one
                            // stays focusable so its tooltip can open.
                            disabled={(locked && !loading) || missing}
                            focusableWhenDisabled={missing || undefined}
                            loading={loading}
                            onClick={() =>
                              action === "start"
                                ? setStarting(backfill.id)
                                : run(backfill.id, action)
                            }
                          >
                            {LABELS[action]}
                          </Button>
                        );
                      })}
                  </Backfill>
                ))}
              </ul>
            )}
            {starting && (
              <AlertDialog
                title={`Start ${starting}?`}
                description="The relay captures the rows to change now and starts writing them. You can pause it later, but not undo it."
                onClose={() => setStarting(null)}
                actions={
                  <>
                    <Button onClick={() => setStarting(null)}>Cancel</Button>
                    <Button
                      variant="primary"
                      onClick={() => {
                        const id = starting;
                        setStarting(null);
                        run(id, "start");
                      }}
                    >
                      Start
                    </Button>
                  </>
                }
              />
            )}
          </div>
        )}
      </Loaded>
    </div>
  );
}

const actions = (backfill: BackfillDto) =>
  ACTIONS[backfill.state].filter(
    (action) => action !== "validate" || backfill.startedAt !== null,
  );

/**
 * The last action's result. One the relay did not confirm, or a validation
 * still running, stays held: Send again repeats its request ID, Discard gives
 * it up. While Send again is in flight the last result stays shown, so focus
 * and context stay where they were.
 */
function LastControl({
  write,
}: {
  write: ReturnType<typeof useWrite<Control>>;
}) {
  const { held, busy, frozen } = write;
  const last = useRef<{ outcome: StaffOutcome<unknown>; sent: Control }>(null);
  if (!busy && held?.outcome && held.sent)
    last.current = { outcome: held.outcome, sent: held.sent };
  const resending = busy && last.current?.sent.requestId === frozen?.requestId;
  const shown = busy ? (resending ? last.current : null) : held;
  const outcome = shown?.outcome;
  const sent = shown?.sent;
  if (!outcome || !sent) return null;
  const what = `${LABELS[sent.action]} ${sent.id}`;
  const recovery = frozen && (
    <>
      <Button size="sm" loading={busy} onClick={() => write.run()}>
        Send again
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={write.discard}>
        Discard
      </Button>
    </>
  );
  if (outcome.ok) {
    const {
      outcome: result,
      detail,
      replayed,
    } = outcome.value as BackfillControlDto;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-body-sm" role="status">
          {what}: {OUTCOMES[result]}
          {detail ? ` (${detail})` : ""}
          {replayed ? ". This repeats an earlier answer." : "."}
        </p>
        {recovery}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-body-sm text-danger" role="alert">
        {what}: {describe(outcome.failure)}
      </p>
      {recovery}
    </div>
  );
}

/** A source position as the definition records it; none shows as a dash. */
const position = (value: unknown) =>
  value === null || value === undefined ? null : JSON.stringify(value);

function Backfill({
  backfill: b,
  children,
}: {
  backfill: BackfillDto;
  children: ReactNode;
}) {
  const check = b.diagnosticValidation;
  return (
    <li className="flex flex-col gap-1.5 rounded-md border px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-body-sm">{b.id}</span>
        <Badge tone={TONES[b.state]}>{b.state}</Badge>
        {!b.inBuild && <Badge tone="warning">not in this build</Badge>}
        {b.gatesReadiness && <Badge>gates readiness</Badge>}
        <span className="flex flex-1 justify-end gap-1">{children}</span>
      </div>
      {b.description && (
        <p className="text-body-sm text-secondary">{b.description}</p>
      )}
      <Row label="Items">{b.items}</Row>
      <Row label="Batches">{b.batches}</Row>
      <Row label="Bound" mono>
        {position(b.upperBound)}
      </Row>
      <Row label="Checkpoint" mono>
        {position(b.checkpoint)}
      </Row>
      {b.attempts > 0 && <Row label="Attempts">{b.attempts}</Row>}
      {b.retryAt && <Row label="Next retry">{absoluteTime(b.retryAt)}</Row>}
      {b.lastError && <Row label="Last error">{b.lastError}</Row>}
      {b.validation && (
        <Row label="Validation">
          {`${b.validation.outcome === "success" ? "passed" : "failed"} ${time(b.validation.at)}`}
          {b.validation.detail ? `: ${b.validation.detail}` : ""}
        </Row>
      )}
      {check && (
        <Row label="Last check">
          {`${OUTCOMES[check.outcome]} ${time(check.at)}`}
          {check.detail ? `: ${check.detail}` : ""}
        </Row>
      )}
      {b.claim && (
        <Row label="Worker" mono>
          {b.claim.owner}
        </Row>
      )}
      <Row label="Started">{b.startedAt ? time(b.startedAt) : null}</Row>
      {b.completedAt && <Row label="Completed">{time(b.completedAt)}</Row>}
    </li>
  );
}
