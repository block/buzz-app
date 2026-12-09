import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { GroupAddress } from "../../features/group-agents/binding";
import {
  inviteGroupAgent,
  isGroupAgentDestination,
  readGroupAgents,
} from "../../features/group-agents/community";
import { useChannelList } from "../../features/relay/react";
import type { RelaySession } from "../../features/relay/session";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { InlineHeader } from "../../shared/design-system/ui/Header";
import { Input } from "../../shared/design-system/ui/Input";
import { PreferenceRow } from "../../shared/design-system/ui/PreferenceRow";
import { Select } from "../../shared/design-system/ui/Select";
import { SettingsGroup } from "../../shared/design-system/ui/SettingsGroup";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { abbreviatedPublicKey } from "../../shared/identity/public-key";
import type { Builderlab } from "../builderlab/service";
import styles from "./GroupsPage.module.css";

type CreateAgent = NonNullable<Builderlab["createGroupAgent"]>;
type SetupFeedback = { text: string; pending?: boolean };
type PendingSetup = SetupFeedback & { name: string };
const pendingActivation =
  "Ownership is verified. The provider is still activating this agent.";

export function GroupAgents({
  session,
  owner,
  groupName,
  create,
  community,
  canManage,
}: {
  session: RelaySession;
  owner: GroupAddress;
  groupName: string;
  community: string;
  create: CreateAgent | undefined;
  canManage: boolean;
}) {
  const [agents, setAgents] = useState<
    Awaited<ReturnType<typeof readGroupAgents>>
  >([]);
  const [bindingError, setBindingError] = useState("");
  const [profileError, setProfileError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [creating, setCreating] = useState(false);
  const [pendingSetup, setPendingSetup] = useState<PendingSetup>();
  const [inviting, setInviting] = useState<{ pubkey: string; name: string }>();
  const { relay, group } = owner;
  const profiles = useSyncExternalStore(
    session.profiles.subscribe,
    session.profiles.snapshot,
  );
  const profileEpoch = () =>
    `${session.profiles.generation?.() ?? 0}:${session.profiles.evictions?.() ?? 0}`;
  const profileRevision = useSyncExternalStore(
    session.profiles.subscribe,
    profileEpoch,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt requests a fresh read after setup or an error.
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, session.lifetimeSignal]);
    void readGroupAgents(session, { relay, group }, signal).then(
      (found) => {
        if (signal.aborted) return;
        setAgents(found);
        setBindingError("");
      },
      () => {
        if (!signal.aborted) {
          setAgents([]);
          setBindingError("Shared agents couldn't load.");
        }
      },
    );
    return () => controller.abort();
  }, [session, relay, group, attempt]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a cache purge or eviction may drop a displayed agent.
  useEffect(() => {
    if (!agents.length) return;
    let current = true;
    void session.profiles
      .ensure(
        agents.map(({ pubkey }) => pubkey),
        "foreground",
      )
      .then(
        () => {
          if (current) setProfileError("");
        },
        () => {
          if (current && !session.lifetimeSignal.aborted)
            setProfileError("Shared agent profiles couldn't load.");
        },
      );
    return () => {
      current = false;
    };
  }, [session, agents, profileRevision]);
  const error = bindingError || (agents.length ? profileError : "");
  if (!create && !agents.length && !error) return null;
  return (
    <div className={styles.section}>
      <InlineHeader
        title="Shared agents"
        actions={
          create && canManage ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              {pendingSetup ? "Resume agent setup" : "New shared agent"}
            </Button>
          ) : undefined
        }
      />
      {error && (
        <p role="alert" className="text-body-sm text-danger">
          {error}{" "}
          <Button
            size="inline"
            variant="link"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </Button>
        </p>
      )}
      {!!agents.length && (
        <SettingsGroup>
          {agents.map(({ pubkey }) => {
            const profile = profiles.get(pubkey);
            const name =
              profile?.name ?? abbreviatedPublicKey(pubkey) ?? pubkey;
            const published = !!profile && !profile.nameIsFallback;
            return (
              <PreferenceRow
                key={pubkey}
                title={name}
                subtitle={`Owned by ${groupName}`}
                trailing={
                  canManage && published ? (
                    <Button
                      size="sm"
                      aria-label={`Invite ${name} to a channel`}
                      onClick={() => setInviting({ pubkey, name })}
                    >
                      Invite
                    </Button>
                  ) : undefined
                }
              />
            );
          })}
        </SettingsGroup>
      )}
      {creating && create && (
        <CreateGroupAgentDialog
          create={create}
          session={session}
          community={community}
          owner={owner}
          groupName={groupName}
          pendingSetup={pendingSetup}
          onPendingSetup={setPendingSetup}
          close={() => setCreating(false)}
          refresh={() => setAttempt((n) => n + 1)}
        />
      )}
      {inviting && (
        <InviteGroupAgentDialog
          session={session}
          owner={owner}
          agent={inviting}
          close={() => setInviting(undefined)}
        />
      )}
    </div>
  );
}

function CreateGroupAgentDialog({
  create,
  session,
  community,
  owner,
  groupName,
  pendingSetup,
  onPendingSetup,
  close,
  refresh,
}: {
  create: CreateAgent;
  session: RelaySession;
  community: string;
  owner: GroupAddress;
  groupName: string;
  pendingSetup: PendingSetup | undefined;
  onPendingSetup(setup: PendingSetup | undefined): void;
  close(): void;
  refresh(): void;
}) {
  const [name, setName] = useState(pendingSetup?.name ?? "");
  const bound = pendingSetup !== undefined;
  const notify = useToastNotification();
  return (
    <GroupAgentDialog
      title="New shared agent"
      description={`This agent will be owned by ${groupName}.`}
      action={bound ? "Retry setup" : "Create agent"}
      initialFeedback={pendingSetup}
      enabled={!!name.trim()}
      cancellable
      close={close}
      submit={async (signal) => {
        const result = await create({
          session,
          community,
          owner,
          name,
          signal,
        });
        signal.throwIfAborted();
        refresh();
        if (result.status === "pending") {
          onPendingSetup({ name, text: pendingActivation, pending: true });
          return pendingActivation;
        }
        onPendingSetup(undefined);
        notify("Shared agent created.", "success");
      }}
    >
      <Field label="Name">
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={64}
          disabled={bound}
          autoFocus
        />
      </Field>
    </GroupAgentDialog>
  );
}

function InviteGroupAgentDialog({
  session,
  owner,
  agent,
  close,
}: {
  session: RelaySession;
  owner: GroupAddress;
  agent: { pubkey: string; name: string };
  close(): void;
}) {
  const [destination, setDestination] = useState("");
  const channels = useChannelList(session.channels).channels.filter(
    (channel) =>
      isGroupAgentDestination(session, channel) &&
      !channel.members?.includes(agent.pubkey),
  );
  const options = channels.map(({ id, name }) => ({ value: id, label: name }));
  const notify = useToastNotification();
  return (
    <GroupAgentDialog
      title={`Invite ${agent.name}`}
      description="Choose a channel to give this agent access."
      action="Invite to channel"
      enabled={options.some(({ value }) => value === destination)}
      close={close}
      submit={async (signal) => {
        await inviteGroupAgent(
          session,
          owner,
          { pubkey: agent.pubkey, channelId: destination },
          signal,
        );
        signal.throwIfAborted();
        notify("Agent invited to the channel.", "success");
      }}
    >
      {options.length ? (
        <Select
          label="Destination channel"
          value={destination}
          variant="field"
          placeholder="Choose a channel"
          groups={[{ label: "", options }]}
          onValueChange={setDestination}
        />
      ) : (
        <p role="status" className="text-body text-subtle">
          There are no available destination channels.
        </p>
      )}
    </GroupAgentDialog>
  );
}

function GroupAgentDialog({
  title,
  description,
  action,
  enabled,
  initialFeedback,
  cancellable = false,
  close,
  submit,
  children,
}: {
  title: string;
  description: string;
  action: string;
  enabled: boolean;
  initialFeedback?: SetupFeedback | undefined;
  cancellable?: boolean;
  close(): void;
  submit(signal: AbortSignal): Promise<string | undefined>;
  children: ReactNode;
}) {
  const [feedback, setFeedback] = useState(initialFeedback);
  const [working, setWorking] = useState(false);
  const attempt = useRef<AbortController>(undefined);
  const preventClose = working && !cancellable;
  useEffect(() => () => attempt.current?.abort(), []);
  const run = async () => {
    if (attempt.current || !enabled) return;
    const controller = new AbortController();
    attempt.current = controller;
    setWorking(true);
    setFeedback(undefined);
    try {
      const text = await submit(controller.signal);
      if (!controller.signal.aborted) {
        if (text) setFeedback({ text, pending: true });
        else close();
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setFeedback({
          text: error instanceof Error ? error.message : "The request failed.",
        });
    } finally {
      attempt.current = undefined;
      if (!controller.signal.aborted) setWorking(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      preventClose={preventClose}
      title={title}
      description={description}
      actions={
        <>
          <Button disabled={preventClose} onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!enabled}
            loading={working}
            variant="prominent"
            onClick={() => void run()}
          >
            {action}
          </Button>
        </>
      }
    >
      <form
        className={styles.section}
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <fieldset className={styles.section} disabled={working}>
          {children}
        </fieldset>
        {feedback && (
          <p
            role={feedback.pending ? "status" : "alert"}
            className={
              feedback.pending
                ? "text-body-sm text-subtle"
                : "text-body-sm text-danger"
            }
          >
            {feedback.text}
          </p>
        )}
      </form>
    </Dialog>
  );
}
