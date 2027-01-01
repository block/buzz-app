import { useEffect, useState } from "react";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Button } from "../../shared/design-system/ui/Button";
import { Field } from "../../shared/design-system/ui/Field";
import { Input } from "../../shared/design-system/ui/Input";
import { Select } from "../../shared/design-system/ui/Select";
import { typedPublicKey } from "../../shared/identity/public-key";
import type {
  OperatorDto,
  StaffRequest,
  StaffRole,
  StaffRoleSource,
} from "../../features/relay-staff/contract";
import {
  AWAITING,
  pendingAnswer,
  proposal,
  useCommands,
  usePending,
} from "./Approvals";
import { LastWrite } from "./recovery";
import { describe, useRead, useSession, useWrite } from "./session";
import { NamesSource, Person, PeopleScope, usePeople } from "./people";
import { containsSecretKey, Loaded, SECRET_KEY_WARNING } from "./ui";

type Change = Extract<
  StaffRequest,
  { route: "putOperator" } | { route: "deleteOperator" }
>;
type OperatorWrite =
  | Change
  | Extract<StaffRequest, { route: "proposeCommand" }>;

/** The pubkey a roster write changes. */
const target = (write: OperatorWrite) =>
  write.route === "proposeCommand"
    ? (write.command.intent as { pubkey: string }).pubkey
    : write.pubkey;

/** The role a write sets, or null for a removal. */
const changedRole = (write: OperatorWrite) =>
  write.route === "putOperator"
    ? write.role
    : write.route === "proposeCommand" &&
        write.command.kind === "operator_upsert"
      ? (write.command.intent as { role: StaffRole }).role
      : null;

const SOURCES: Record<StaffRoleSource, string> = {
  config: "config",
  owner_fallback: "owner (fallback)",
  db: "db",
};
const ROLES = [
  {
    label: "",
    options: [
      { value: "moderator", label: "moderator" },
      { value: "operator", label: "operator" },
    ],
  },
];

/** Config-backed staff come from relay configuration and cannot change here. */
const configBacked = (operator: OperatorDto) =>
  operator.sources.some((source) => source !== "db");

export function Operators() {
  const { context, staff } = useSession();
  const [list, reload] = useRead({ route: "listOperators" }, [context]);
  const [input, setInput] = useState("");
  const [role, setRole] = useState<StaffRole>("moderator");
  /** Form validation, or a settled write's refusal shown once. */
  const [error, setError] = useState("");
  const commands = useCommands();
  /**
   * A change to your own entry re-checks your role. Under dual control the
   * relay holds the change for a second operator instead of applying it.
   */
  const write = useWrite<OperatorWrite>(
    "operators",
    (outcome, change, held) => {
      if (!outcome.ok) {
        if (!held) setError(`${what(change)}: ${describe(outcome.failure)}`);
        commands.recheck(outcome.failure);
        // Shows whether an unconfirmed first attempt landed.
        reload();
        return;
      }
      const adds =
        change.route === "putOperator" ||
        (change.route === "proposeCommand" &&
          change.command.kind === "operator_upsert");
      if (adds) setInput("");
      if (pendingAnswer({ outcome }) === null) reload();
      else commands.reload();
      if (target(change) === context.signer) staff.reprobe(context);
    },
  );
  const pending = usePending();
  const answered = pendingAnswer(write.held);
  const proposed = answered && pending.has(answered) ? answered : null;
  // Once the proposal is over, its result is on the roster.
  const [shownProposal, setShownProposal] = useState(proposed);
  useEffect(() => {
    if (proposed === shownProposal) return;
    if (shownProposal) reload();
    setShownProposal(proposed);
  }, [proposed, shownProposal, reload]);
  const working = write.busy && write.frozen ? target(write.frozen) : null;
  /**
   * Every operator change shares one write, so all controls wait for it, and
   * for an unconfirmed one to be sent again or discarded.
   */
  const busy = write.busy || write.frozen !== null || commands.resolving;
  const refresh = () => {
    reload();
    commands.reload();
  };
  const [removing, setRemoving] = useState<OperatorDto | null>(null);
  const pubkey = typedPublicKey(input);
  const secret = containsSecretKey(input);
  // The held write's target too: someone being added isn't on the roster yet.
  const keys = [
    ...(list.state === "ok" ? list.value.map((o) => o.pubkey) : []),
    ...(write.held?.sent ? [target(write.held.sent)] : []),
  ];
  const names = usePeople(keys);
  const what = (sent: OperatorWrite) => {
    const who = names.text(target(sent));
    const role = changedRole(sent);
    return role ? `Set ${who} to ${role}` : `Remove ${who}`;
  };

  const after = (change: Change) => {
    setError("");
    write.run(
      !commands.viaCommands
        ? change
        : proposal(
            change.route === "putOperator"
              ? {
                  kind: "operator_upsert",
                  intent: { pubkey: change.pubkey, role: change.role },
                }
              : { kind: "operator_remove", intent: { pubkey: change.pubkey } },
          ),
    );
  };
  const add = (operators: OperatorDto[]) => {
    if (!pubkey) return;
    const existing = operators.find((operator) => operator.pubkey === pubkey);
    if (existing)
      return setError(
        `Already staff as ${existing.effectiveRole}. Change their role on their row.`,
      );
    after({ route: "putOperator", pubkey, role });
  };

  return (
    <div className="flex flex-col gap-4">
      <LastWrite write={write} what={what} heldOnly />
      {proposed && (
        <p className="text-body-sm" role="status">
          {AWAITING}
        </p>
      )}
      {error && !write.frozen && (
        <p className="text-body-sm text-danger" role="alert">
          {error}
        </p>
      )}
      <Loaded read={list} onRetry={refresh}>
        {(operators) => (
          <div className="flex flex-col gap-4">
            <div className="flex justify-end">
              <Button size="sm" variant="ghost" onClick={refresh}>
                Refresh
              </Button>
            </div>
            <div className="flex flex-col gap-2 rounded-md border px-3 py-2.5">
              <p className="text-caption font-medium text-secondary">
                Add staff
              </p>
              <div className="flex items-end gap-2">
                <Field
                  label="Public key"
                  error={secret ? SECRET_KEY_WARNING : undefined}
                >
                  <Input
                    placeholder="npub or 64-hex public key"
                    value={input}
                    disabled={busy}
                    onChange={(event) => setInput(event.target.value)}
                  />
                </Field>
                <Select
                  label="Role"
                  variant="compact"
                  value={role}
                  groups={ROLES}
                  disabled={busy}
                  onValueChange={(value) => setRole(value as StaffRole)}
                />
                <Button
                  size="sm"
                  loading={working !== null && working === pubkey}
                  disabled={!pubkey || busy}
                  onClick={() => add(operators)}
                >
                  Add
                </Button>
              </div>
            </div>
            {operators.length === 0 ? (
              <p className="text-body-sm text-secondary">
                No staff configured.
              </p>
            ) : (
              <PeopleScope people={names}>
                <NamesSource />
                <ul className="flex flex-col gap-1">
                  {operators.map((operator) => {
                    const fixed = configBacked(operator);
                    const name = names.text(operator.pubkey);
                    return (
                      <li
                        key={operator.pubkey}
                        className="flex items-center gap-2 rounded-md border px-3 py-2 text-body-sm"
                      >
                        <span className="min-w-0 flex-1">
                          <Person
                            pubkey={operator.pubkey}
                            detail={
                              operator.pubkey === context.signer
                                ? "you"
                                : undefined
                            }
                          />
                        </span>
                        <span className="text-caption text-secondary">
                          {operator.sources
                            .map((source) => SOURCES[source])
                            .join(", ")}
                        </span>
                        {fixed ? (
                          <span className="text-caption">
                            {operator.effectiveRole}
                          </span>
                        ) : (
                          <Select
                            label={`Role for ${name}`}
                            variant="compact"
                            value={operator.effectiveRole}
                            groups={ROLES}
                            disabled={busy}
                            onValueChange={(value) =>
                              value !== operator.effectiveRole &&
                              after({
                                route: "putOperator",
                                pubkey: operator.pubkey,
                                role: value as StaffRole,
                              })
                            }
                          />
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={fixed || busy}
                          title={
                            fixed
                              ? "Set in relay configuration; cannot be removed here"
                              : undefined
                          }
                          onClick={() => setRemoving(operator)}
                        >
                          Remove
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </PeopleScope>
            )}
            {removing && (
              <AlertDialog
                title="Remove staff?"
                description={`${
                  removing.pubkey === context.signer
                    ? "You are removing your own staff access. You may not be able to undo this."
                    : `${names.text(removing.pubkey)} (${removing.effectiveRole}) loses relay staff access.`
                }${
                  commands.unknown
                    ? " If this relay requires a second operator, this waits for their approval in Approvals; otherwise it takes effect right away."
                    : commands.dual
                      ? " A second operator must approve it in Approvals first."
                      : ""
                }`}
                onClose={() => setRemoving(null)}
                actions={
                  <>
                    <Button onClick={() => setRemoving(null)}>Cancel</Button>
                    <Button
                      variant="destructive"
                      disabled={commands.resolving}
                      onClick={() => {
                        const target = removing.pubkey;
                        setRemoving(null);
                        after({ route: "deleteOperator", pubkey: target });
                      }}
                    >
                      {commands.unknown
                        ? "Submit"
                        : commands.dual
                          ? "Propose"
                          : "Remove"}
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
