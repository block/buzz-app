import { useRef } from "react";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { PreferenceRow } from "../../shared/design-system/ui/PreferenceRow";
import { SettingsGroup } from "../../shared/design-system/ui/SettingsGroup";
import {
  commandLabel,
  commandSummary,
  intentPeople,
  normalizedPubkey,
  startReceipt,
  unsupported,
  type CommandDto,
  type CommandProposal,
  type StaffFailure,
  type StaffRequest,
} from "../../features/relay-staff/contract";
import { useRead, useSession, useWrite, type Tracked } from "./session";
import { LastWrite } from "./recovery";
import { NamesSource, Person, PeopleScope, usePeople } from "./people";
import { Loaded, time } from "./ui";

export type Proposal = Extract<StaffRequest, { route: "proposeCommand" }>;
type Decision = Extract<
  StaffRequest,
  { route: "approveCommand" } | { route: "cancelCommand" }
>;

/** A fresh proposal: one command ID per user action. */
export const proposal = (command: CommandProposal): Proposal => ({
  route: "proposeCommand",
  requestId: crypto.randomUUID(),
  command,
});

const DECIDED: Record<Decision["route"], string> = {
  approveCommand: "Approve",
  cancelCommand: "Cancel",
};

export const AWAITING =
  "Proposed. It runs once a second operator approves it in Approvals.";

/**
 * The pending operator commands and the relay's signer mode. The command list
 * itself decides the write path: `viaCommands` is false when the relay lacks
 * the command API (older relays keep the direct roster and backfill routes),
 * and when it refuses an owner-fallback operator with no stored grant, who may
 * still edit a one-signer roster directly (to add its first operator). A
 * gateway can refuse the list too, so only the signer's own roster entry,
 * read on refusal, confirms owner fallback; anything else, including an
 * uncoded 403 from a gateway, keeps the command path. An owner-fallback operator who also holds a grant gets the list and
 * uses commands like any other operator. `resolving` is true until the path
 * is known. `recheck` re-reads both after a proposal is refused for its route,
 * so a choice made on a failed read doesn't stick; it never resends.
 */
export function useCommands() {
  const { context, isOperator } = useSession();
  const [list, reload] = useRead({ route: "listCommands" }, [context]);
  const forbidden =
    list.state === "failed" &&
    isOperator &&
    list.failure.category === "forbidden" &&
    list.failure.code === "forbidden";
  const [roster, reloadRoster] = useRead(
    forbidden ? { route: "listOperators" } : null,
    [context, forbidden],
  );
  const refused =
    forbidden &&
    roster.state === "ok" &&
    roster.value.some(
      (operator) =>
        operator.pubkey === context.signer &&
        operator.sources.includes("owner_fallback"),
    );
  const viaCommands =
    !refused && !(list.state === "failed" && unsupported(list.failure));
  // Until the list (and, when refused, the roster) answers, the write path is
  // unknown, so changes that choose it wait.
  const resolving =
    list.state === "loading" || (forbidden && roster.state === "loading");
  const recheck = (failure: StaffFailure) => {
    if (failure.category !== "forbidden" && !unsupported(failure)) return;
    reload();
    if (forbidden) reloadRoster();
  };
  return { list, reload, recheck, viaCommands, refused, resolving };
}

/**
 * The command `accepted` names while it may still wait for approval: until a
 * list read that finished after its acceptance no longer has it. A failed
 * read, or the earlier list a reload keeps on screen, proves nothing.
 */
export function useProposed(
  list: Tracked<{ commands: CommandDto[] }>,
  accepted: string | null,
) {
  const since = useRef<{ id: string; settled: number } | null>(null);
  if (accepted && since.current?.id !== accepted)
    since.current = { id: accepted, settled: list.settled };
  const over =
    list.state === "ok" &&
    list.settled > (since.current?.settled ?? 0) &&
    !list.value.commands.some((command) => command.id === accepted);
  return accepted && !over ? accepted : null;
}

/** The command a proposal write's last answer left pending, if any. */
export const pendingAnswer = (
  held: { outcome: { ok: boolean; value?: unknown } | null } | null,
) => {
  const value = held?.outcome?.ok ? (held.outcome.value as CommandDto) : null;
  return value?.status === "pending" ? value.id : null;
};

/** Pending operator commands, each with Approve and Cancel. */
export function Approvals() {
  const { context, staff, canMutate } = useSession();
  const { list, reload, refused } = useCommands();
  const write = useWrite<Decision, string>("commands", (outcome) => {
    reload();
    if (
      outcome.ok &&
      normalizedPubkey(outcome.value.intent?.pubkey) === context.signer
    )
      staff.reprobe(context);
  });
  // A held decision blocks every other one: a fresh decision would replace it.
  const busy = write.busy || write.frozen !== null;
  const keys =
    list.state === "ok"
      ? list.value.commands.flatMap((c) => [
          c.proposed_by,
          ...intentPeople(c.intent).map(([, pubkey]) => pubkey),
        ])
      : [];
  const names = usePeople(keys);
  const decide = (route: Decision["route"], command: CommandDto) => {
    write.freeze(
      { route, id: command.id },
      commandSummary(command, names.name),
    );
    write.run();
  };
  const what = (sent: Decision, summary: string | undefined) =>
    `${DECIDED[sent.route]} ${summary ?? ""} (command ${sent.id})`.replace(
      /\s+/g,
      " ",
    );

  if (refused)
    return (
      <p className="text-body-sm text-secondary">
        You are an operator by owner fallback, which the relay doesn't accept
        for approvals. Another operator on the roster can propose and approve
        commands.
      </p>
    );
  return (
    <div className="flex flex-col gap-4">
      {/* Outside the list, so a reload that drops the command keeps it. */}
      <LastWrite
        write={write}
        what={what}
        success={(value, sent, recovery) => {
          const receipt = startReceipt(value as CommandDto);
          const failed = receipt?.outcome === "failed";
          return (
            <div className="flex flex-wrap items-center gap-2">
              <p
                className={`text-body-sm ${failed ? "text-danger" : ""}`}
                role={failed ? "alert" : "status"}
              >
                {failed
                  ? `${what(sent, write.held?.meta)}: approved, but the start failed${receipt.detail ? `: ${receipt.detail}` : "."}`
                  : sent.route === "approveCommand"
                    ? "Approved and run."
                    : "Cancelled."}
              </p>
              {recovery}
            </div>
          );
        }}
      />
      <Loaded
        read={list}
        onRetry={reload}
        unsupportedText="This relay doesn't support operator approvals yet."
      >
        {({ signers, commands }) => (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <p className="flex-1 text-body-sm text-secondary">
                {signers === 2
                  ? "Staff changes and backfill starts need a second operator's approval."
                  : "Operators act alone on this relay; commands run when proposed."}
              </p>
              <Button size="sm" variant="ghost" onClick={reload}>
                Refresh
              </Button>
            </div>
            {commands.length === 0 ? (
              <p className="text-body-sm text-secondary">
                Nothing is waiting for approval.
              </p>
            ) : (
              <PeopleScope people={names}>
                <NamesSource />
                <ul className="flex flex-col gap-4">
                  {commands.map((command) => (
                    <Pending
                      key={command.id}
                      command={command}
                      summary={commandSummary(command, names.name)}
                      mine={
                        command.proposed_by.toLowerCase() === context.signer
                      }
                      canMutate={canMutate}
                      working={
                        write.busy && write.frozen?.id === command.id
                          ? write.frozen.route
                          : null
                      }
                      busy={busy}
                      onDecide={(route) => decide(route, command)}
                    />
                  ))}
                </ul>
              </PeopleScope>
            )}
          </div>
        )}
      </Loaded>
    </div>
  );
}

function Pending({
  command,
  summary,
  mine,
  canMutate,
  working,
  busy,
  onDecide,
}: {
  command: CommandDto;
  summary: string;
  mine: boolean;
  canMutate: boolean;
  working: Decision["route"] | null;
  busy: boolean;
  onDecide(route: Decision["route"]): void;
}) {
  // Approving a rename needs the second operator's signed kind:9002, which
  // only the CLI can supply.
  const cliOnly = command.kind === "channel_rename";
  return (
    <li>
      <SettingsGroup>
        <PreferenceRow
          title={
            <span className="flex flex-wrap items-center gap-2">
              <Badge>{commandLabel(command.kind)}</Badge>
              <span>{summary}</span>
            </span>
          }
          subtitle={`Proposed ${time(command.proposed_at)}`}
          trailing={
            canMutate && (
              <span className="flex items-center gap-1">
                {!cliOnly && (
                  <Button
                    size="sm"
                    variant="prominent"
                    aria-label={`Approve ${summary}`}
                    disabled={mine || busy}
                    focusableWhenDisabled={mine || undefined}
                    title={
                      mine
                        ? "You proposed this. Another operator must approve it."
                        : undefined
                    }
                    loading={working === "approveCommand"}
                    onClick={() => onDecide("approveCommand")}
                  >
                    Approve
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Cancel ${summary}`}
                  disabled={busy}
                  loading={working === "cancelCommand"}
                  onClick={() => onDecide("cancelCommand")}
                >
                  Cancel
                </Button>
              </span>
            )
          }
        />
        {cliOnly && (
          <p className="py-2 text-body-sm text-secondary">
            Approve with{" "}
            <code className="select-all">
              buzz operator approve {command.id}
            </code>
            , with <code>--origin</code> or <code>BUZZ_OPERATOR_ORIGIN</code>{" "}
            set to the relay's operator origin.
          </p>
        )}
        <div className="flex flex-wrap gap-4 py-2 text-body-sm">
          {intentPeople(command.intent).map(([field, pubkey]) => (
            <Person
              key={`${field} ${pubkey}`}
              pubkey={pubkey}
              detail={
                field === "pubkey"
                  ? "target"
                  : field.replace(/_pubkey$/, "").replace(/_/g, " ")
              }
            />
          ))}
          <Person
            pubkey={command.proposed_by}
            detail={mine ? "you, proposer" : "proposer"}
          />
        </div>
      </SettingsGroup>
    </li>
  );
}
