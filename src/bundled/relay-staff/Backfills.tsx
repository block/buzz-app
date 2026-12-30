import { useEffect, useState, type ReactNode } from "react";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { PreferenceRow } from "../../shared/design-system/ui/PreferenceRow";
import { SettingsGroup } from "../../shared/design-system/ui/SettingsGroup";
import { WarningCircleIcon } from "../../shared/design-system/icons";
import type {
  BackfillAction,
  BackfillControlDto,
  BackfillDto,
  BackfillState,
  CommandDto,
  StaffRequest,
} from "../../features/relay-staff/contract";
import { startReceipt } from "../../features/relay-staff/contract";
import {
  AWAITING,
  pendingAnswer,
  proposal,
  useCommands,
  usePending,
  type Proposal,
} from "./Approvals";
import { LastWrite } from "./recovery";
import { useRead, useSession, useWrite } from "./session";
import { absoluteTime, Loaded, time } from "./ui";

type Control = Extract<StaffRequest, { route: "controlBackfill" }>;

/**
 * The actions the relay applies from each state (docs/data-backfills.md).
 * Validate also needs a started row: one with no bound has nothing to check.
 * A `validating` row offers no Validate: the worker's validation holds the
 * lock, so the relay would answer that another validation is running.
 */
const ACTIONS: Record<BackfillState, BackfillAction[]> = {
  pending: ["start"],
  running: ["pause", "validate"],
  validating: ["pause"],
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
/**
 * One settled control as a status line; a failed start is an alert with the
 * relay's diagnostic.
 */
function ControlResult({
  what,
  result: { outcome, detail, replayed },
  children,
}: {
  what: string;
  result: BackfillControlDto;
  children?: ReactNode;
}) {
  const failed = outcome === "failed";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p
        className={
          failed
            ? "flex items-center gap-1.5 text-body-sm text-danger"
            : "text-body-sm"
        }
        role={failed ? "alert" : "status"}
      >
        {failed && <WarningCircleIcon />} {what}: {OUTCOMES[outcome]}
        {detail ? ` (${detail})` : ""}
        {replayed ? ". This repeats an earlier answer." : "."}
      </p>
      {children}
    </div>
  );
}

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
  const { context } = useSession();
  const [list, reload] = useRead({ route: "listBackfills" }, [context]);
  const commands = useCommands();
  const write = useWrite<Control>("backfills", (outcome) => {
    reload();
    if (!outcome.ok) commands.recheck(outcome.failure);
  });
  /** Start goes through the command API, which may hold it for approval. */
  const start = useWrite<Proposal>("backfillStart", (outcome) => {
    reload();
    if (outcome.ok) commands.reload();
    else commands.recheck(outcome.failure);
  });
  const pending = usePending();
  const answered = pendingAnswer(start.held);
  const proposed = answered && pending.has(answered) ? answered : null;
  // Once the proposal is over, its result is on the backfill's row.
  const [shownProposal, setShownProposal] = useState(proposed);
  useEffect(() => {
    if (proposed === shownProposal) return;
    if (shownProposal) reload();
    setShownProposal(proposed);
  }, [proposed, shownProposal, reload]);
  /** Backfills with a start awaiting approval, whoever proposed it. */
  const awaiting = new Set(
    [...pending.values()].flatMap((command) =>
      command.kind === "backfill_start" ? [command.intent.id as string] : [],
    ),
  );
  const refresh = () => {
    reload();
    commands.reload();
  };
  const [starting, setStarting] = useState<string | null>(null);
  const locked =
    write.busy || write.frozen !== null || start.busy || start.frozen !== null;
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
  return (
    <div className="flex flex-col gap-4">
      {/* One stable place above the list, so a reload never remounts it and
          focus stays on Send again. */}
      <LastWrite
        write={write}
        what={(sent) => `${LABELS[sent.action]} ${sent.id}`}
        success={(value, sent, recovery) => (
          <ControlResult
            what={`${LABELS[sent.action]} ${sent.id}`}
            result={value as BackfillControlDto}
          >
            {recovery}
          </ControlResult>
        )}
      />
      <LastWrite
        write={start}
        what={(sent) => `Start ${startOf(sent)}`}
        success={(value, sent, recovery) => {
          const command = value as CommandDto;
          const what = `Start ${startOf(sent)}`;
          const receipt = startReceipt(command);
          if (receipt)
            return (
              <ControlResult what={what} result={receipt}>
                {recovery}
              </ControlResult>
            );
          // A proposal no longer pending shows its result on the row.
          if (command.status === "pending" && proposed !== command.id)
            return null;
          return (
            <p className="text-body-sm" role="status">
              {what}:{" "}
              {command.status === "pending"
                ? AWAITING
                : command.status === "executed"
                  ? "done."
                  : "cancelled."}
            </p>
          );
        }}
      />
      <Loaded
        read={list}
        onRetry={refresh}
        unsupportedText="This relay doesn't support backfills yet."
      >
        {({ backfills }) => (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <p className="flex-1 text-body-sm text-secondary">
                Progress counts only committed work. A backfill has no known
                total.
              </p>
              <Button size="sm" variant="ghost" onClick={refresh}>
                Refresh
              </Button>
            </div>
            {backfills.length === 0 ? (
              <p className="text-body-sm text-secondary">
                No backfills are registered.
              </p>
            ) : (
              <ul className="flex flex-col gap-4">
                {backfills.map((backfill) => (
                  <Backfill key={backfill.id} backfill={backfill}>
                    {actions(backfill).map((action) => {
                      const missing =
                        NEEDS_BUILD.has(action) && !backfill.inBuild;
                      const loading =
                        (write.busy &&
                          write.frozen?.id === backfill.id &&
                          write.frozen.action === action) ||
                        (action === "start" &&
                          start.busy &&
                          startOf(start.frozen) === backfill.id);
                      return (
                        <Button
                          key={action}
                          size="sm"
                          variant={action === "start" ? "prominent" : "subtle"}
                          aria-label={`${LABELS[action]} ${backfill.id}`}
                          title={missing ? NOT_IN_BUILD : undefined}
                          // The loading button keeps focus; a missing one
                          // stays focusable so its tooltip can open.
                          disabled={
                            (locked && !loading) ||
                            missing ||
                            (action === "start" &&
                              (commands.resolving || awaiting.has(backfill.id)))
                          }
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
                description={
                  commands.unknown
                    ? "If this relay requires a second operator, this start waits for their approval in Approvals and the rows to change are captured then. Otherwise the relay captures them now and starts writing them. You can pause it later, but not undo it."
                    : commands.dual
                      ? "A second operator must approve this start in Approvals. The relay captures the rows to change at that approval and starts writing them. You can pause it later, but not undo it."
                      : "The relay captures the rows to change now and starts writing them. You can pause it later, but not undo it."
                }
                onClose={() => setStarting(null)}
                actions={
                  <>
                    <Button onClick={() => setStarting(null)}>Cancel</Button>
                    <Button
                      variant="primary"
                      disabled={commands.resolving || awaiting.has(starting)}
                      onClick={() => {
                        const id = starting;
                        setStarting(null);
                        if (commands.viaCommands)
                          start.run(
                            proposal({
                              kind: "backfill_start",
                              intent: { id },
                            }),
                          );
                        else run(id, "start");
                      }}
                    >
                      {commands.unknown
                        ? "Submit"
                        : commands.dual
                          ? "Propose"
                          : "Start"}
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

const startOf = (write: Proposal | null) =>
  write?.command.kind === "backfill_start" ? write.command.intent.id : null;

/** A source position as the definition records it. */
const position = (value: unknown) =>
  value === null || value === undefined ? "—" : JSON.stringify(value);

/** A labelled value in a backfill's summary strip. */
function Fact({
  label,
  children,
  mono,
}: {
  label: string;
  children: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-caption text-secondary">{label}</span>
      <span className={`text-body-sm ${mono ? "break-all font-mono" : ""}`}>
        {children}
      </span>
    </div>
  );
}

/**
 * One backfill as a settings group: its header row with the actions, a
 * summary strip, then only the rows its state needs.
 */
function Backfill({
  backfill: b,
  children,
}: {
  backfill: BackfillDto;
  children: ReactNode;
}) {
  const check = b.diagnosticValidation;
  const retry =
    b.attempts > 0 || b.retryAt
      ? [
          b.attempts > 0 ? `Attempt ${b.attempts}.` : null,
          b.retryAt ? `Next retry ${absoluteTime(b.retryAt)}.` : null,
        ]
          .filter(Boolean)
          .join(" ")
      : null;
  return (
    <li>
      <SettingsGroup>
        <PreferenceRow
          title={
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-mono">{b.id}</span>
              <Badge tone={TONES[b.state]}>{b.state}</Badge>
              {!b.inBuild && <Badge tone="warning">not in this build</Badge>}
              {b.gatesReadiness && <Badge>gates readiness</Badge>}
            </span>
          }
          subtitle={b.description || undefined}
          trailing={<span className="flex items-center gap-1">{children}</span>}
        />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-4 py-3">
          <Fact label="Items">{b.items.toLocaleString()}</Fact>
          <Fact label="Batches">{b.batches.toLocaleString()}</Fact>
          <Fact label="Started">
            {b.startedAt ? time(b.startedAt) : "Not started"}
          </Fact>
          {b.completedAt && (
            <Fact label="Completed">{time(b.completedAt)}</Fact>
          )}
          {b.validation && (
            <Fact label="Validation">
              {b.validation.outcome === "success" ? "Passed" : "Failed"}
              {b.validation.at && ` ${time(b.validation.at)}`}
            </Fact>
          )}
          <Fact label="Worker" mono={b.claim !== null}>
            {b.claim?.owner ?? "—"}
          </Fact>
        </div>
        {b.lastError && (
          <PreferenceRow
            tone="danger"
            title="Last error"
            subtitle={b.lastError}
          />
        )}
        {retry && <PreferenceRow title="Retry" subtitle={retry} />}
        {b.validation?.detail && (
          <PreferenceRow
            title="Validation detail"
            subtitle={b.validation.detail}
          />
        )}
        {check && (
          <PreferenceRow
            title="Last check"
            subtitle={`${OUTCOMES[check.outcome]} ${time(check.at)}${check.detail ? `: ${check.detail}` : ""}`}
          />
        )}
        {b.startedAt && (
          <PreferenceRow
            title="Details"
            subtitle={
              <span className="font-mono">
                Bound <span>{position(b.upperBound)}</span> · Checkpoint{" "}
                <span>{position(b.checkpoint)}</span>
              </span>
            }
          />
        )}
      </SettingsGroup>
    </li>
  );
}
