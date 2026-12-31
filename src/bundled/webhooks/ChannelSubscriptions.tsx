import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  ChannelLauncherProps,
  PanelProps,
} from "../../features/panels/service";
import { useRelayConnection } from "../../features/relay/react";
import type { RelayData } from "../../features/relay/service";
import type { RelaySession } from "../../features/relay/session";
import {
  WebhooksLogoIcon,
  PlusIcon,
  BellIcon,
} from "../../shared/design-system/icons";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { DiscardChanges } from "../../shared/design-system/ui/DiscardChanges";
import { EmptyState } from "../../shared/design-system/ui/EmptyState";
import { LoadingRegion } from "../../shared/design-system/ui/LoadingRegion";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { InlineHeader } from "../../shared/design-system/ui/Header";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { Combobox } from "../../shared/design-system/ui/Combobox";
import {
  abbreviatedPublicKey,
  canonicalPublicKey,
} from "../../shared/identity/public-key";
import { draftFilter, FilterEditor, filterDraft } from "./FilterEditor";
import { ErrorText, message } from "./fields";
import { type GatewayHost, useGateway } from "./gateway";
import { OwnerName } from "./IdentityName";
import { IntegrationRow } from "./IntegrationRow";
import {
  ownerLabel,
  useIdentities,
  useIntegrations,
  useAddPolicy,
  useReusable,
  providerHint,
  managedProvider,
} from "./integrations";
import { describeDelivery } from "./filters";
import {
  addMember,
  ensureSubscription,
  parseSubscription,
  removeMember,
  removeSubscription,
  SUBSCRIPTION_TYPE,
  SubscriptionUnconfirmed,
  subscribed as stillSubscribed,
  writer,
} from "./subscriptions";
import styles from "./Webhooks.module.css";

type Session = RelaySession;
type SyncView = ReturnType<Session["artifacts"]["sync"]>;
type Services = { relay: RelayData; host: GatewayHost };

const subscribable = new Set(["stream", "forum"]);

const NO_MEMBER_CHANGES =
  "This connection can't change channel members, so integrations can't be changed here.";
const unsubscribed = () => () => {};
const noList = () => undefined;
const LOADING: ReturnType<SyncView["snapshot"]> = {
  status: "loading",
  events: [],
};
const loading = () => LOADING;

function useSubscriptions(session: Session, channelId: string) {
  const [view, setView] = useState<SyncView>();
  useEffect(() => {
    const opened = session.artifacts.sync({
      artifact: "current",
      kinds: [45010],
      "#h": [channelId],
      "#type": [SUBSCRIPTION_TYPE],
    });
    setView(opened);
    return () => opened.dispose();
  }, [session, channelId]);
  const snapshot = useSyncExternalStore(
    view?.subscribe ?? unsubscribed,
    view?.snapshot ?? loading,
  );
  const subscriptions = useMemo(
    () => snapshot.events.flatMap((event) => parseSubscription(event) ?? []),
    [snapshot.events],
  );
  // The relay restarts the sync whenever the channel's members change, which
  // adding or removing an integration does. The view recovers by itself.
  const error = snapshot.error?.startsWith("resync:")
    ? undefined
    : snapshot.error;
  return { status: snapshot.status, error, subscriptions };
}

type Subscription = NonNullable<ReturnType<typeof parseSubscription>>;
type Action =
  | { kind: "add" }
  | { kind: "edit" | "remove"; subscription: Subscription };
type Channel = {
  session: Session;
  channelName: string;
  channelId: string;
};
type Directory = ReturnType<typeof useIntegrations> & {
  identity: ReturnType<typeof useIdentities>;
  subscriptions: Subscription[];
  reusable: ReturnType<typeof useReusable>;
  archiveState:
    | ReturnType<NonNullable<Session["archives"]>["snapshot"]>
    | undefined;
};

async function saveSubscription(
  session: Session,
  channelId: string,
  target: string,
  filter: string,
  expectedId: string | undefined,
) {
  const adding = expectedId === undefined;
  let added = false;
  if (adding) {
    if (!session.memberAdministration.available)
      throw new Error(NO_MEMBER_CHANGES);
    writer(session);
    added = await addMember(session.memberAdministration, channelId, target);
  }
  try {
    await ensureSubscription(session, channelId, target, filter.trim(), {
      adding,
      expectedId,
    });
  } catch (reason) {
    if (added && reason instanceof SubscriptionUnconfirmed)
      throw new Error(
        `${message(reason)} The integration stays in the channel's members in case the subscription went through; check this channel's integrations before removing it.`,
      );
    // Another manager may have subscribed the same agent meanwhile; its
    // membership then belongs to their subscription.
    if (
      added &&
      !(await stillSubscribed(session, channelId, target).catch(() => false))
    )
      await removeMember(session.memberAdministration, channelId, target).catch(
        () => {
          throw new Error(
            `${message(reason)} Removing the integration from the channel also failed; remove it from the channel's members.`,
          );
        },
      );
    throw reason;
  }
}

function IntegrationPicker({
  session,
  integrations,
  error,
  retry,
  subscriptions,
  reusable,
  identity,
  selected,
  archiveState,
  disabled,
  onPick,
}: Directory & {
  session: Session;
  selected: string | undefined;
  disabled: boolean;
  onPick: (agent: string, name: string | undefined) => void;
}) {
  const archives = session.archives;
  useEffect(() => {
    void archives?.refresh();
  }, [archives]);
  const [showAll, setShowAll] = useState(false);

  const archiveError =
    archiveState?.status === "error" && archiveState.readAt === undefined;
  if (archiveError || (!integrations && error))
    return (
      <>
        <ErrorText>
          {archiveError ? "Couldn't load archived integrations." : error}
        </ErrorText>
        <div>
          <Button
            onClick={archiveError ? () => void archives?.refresh() : retry}
          >
            Retry
          </Button>
        </div>
      </>
    );
  if (
    !integrations ||
    (archiveState?.readAt === undefined &&
      (archiveState?.status === "idle" || archiveState?.status === "loading"))
  )
    return (
      <LoadingRegion pending label="Loading integrations…">
        {null}
      </LoadingRegion>
    );

  const unavailable = new Set([
    ...subscriptions.map(({ agent }) => agent),
    ...(archiveState?.archived ?? []),
  ]);
  const nameCounts = new Map<string, number>();
  const available = integrations
    .filter(({ agent }) => agent === selected || !unavailable.has(agent))
    .map((entry) => {
      const source = identity(entry.agent, entry.name, true);
      nameCounts.set(source.name, (nameCounts.get(source.name) ?? 0) + 1);
      return {
        key: entry.agent,
        source,
        entry,
        label: `${source.name} (${ownerLabel(session.viewer, entry.owner, identity)})`,
      };
    })
    .sort(
      (a, b) =>
        Number(!!b.entry.owner && b.entry.owner === session.viewer) -
          Number(!!a.entry.owner && a.entry.owner === session.viewer) ||
        a.source.name.localeCompare(b.source.name),
    );
  // If the relay can't say what is reusable, list everything rather than
  // hide integrations that are.
  const suggested = reusable
    ? available.filter(
        ({ key, entry }) =>
          key === selected ||
          reusable.has(key) ||
          (!!entry.owner && entry.owner === session.viewer) ||
          managedProvider(session, key) !== undefined,
      )
    : available;
  // Keep the picker in place while reading, so focus can start on it.
  const loading = reusable === undefined;
  const options = loading ? [] : showAll ? available : suggested;
  const picked = options.find((item) => item.key === selected);
  function optionRow(item: (typeof options)[number], compact = false) {
    return (
      <IntegrationRow
        source={item.source}
        name={item.entry.name}
        provider={managedProvider(session, item.key)}
        owner={item.entry.owner}
        viewer={session.viewer}
        identity={identity}
        compact={compact}
        showKey={
          !compact &&
          (!item.entry.owner || nameCounts.get(item.source.name) !== 1)
        }
      />
    );
  }
  if (!available.length)
    return (
      <p className={styles.help}>
        {subscriptions.length
          ? "All available integrations are already in this channel."
          : "No integrations yet. Connect a service on the Integrations page first."}
      </p>
    );
  const picker = (
    <Combobox.Root
      items={options}
      value={picked ?? null}
      disabled={disabled}
      itemToStringLabel={(item) => item.label}
      itemToStringValue={(item) => item.key}
      isItemEqualToValue={(a, b) => a.key === b.key}
      filter={(item, query) =>
        item.label.toLowerCase().includes(query.trim().toLowerCase()) ||
        abbreviatedPublicKey(item.key)?.includes(query.trim()) === true ||
        canonicalPublicKey(item.key)?.includes(query.trim()) === true
      }
      autoHighlight
      onValueChange={(item) => {
        if (item && item.key !== selected) onPick(item.key, item.entry.name);
      }}
    >
      <Combobox.Trigger label="Integration" disabled={disabled}>
        {picked ? optionRow(picked, true) : "Choose an integration"}
      </Combobox.Trigger>
      <Combobox.Popup
        search
        empty={loading ? "Loading integrations…" : "No matching integrations."}
        size="compact"
      >
        <Combobox.List>
          {(item: (typeof options)[number]) => (
            <Combobox.Item key={item.key} aria-label={item.label} value={item}>
              {optionRow(item)}
            </Combobox.Item>
          )}
        </Combobox.List>
      </Combobox.Popup>
    </Combobox.Root>
  );
  return (
    <>
      {loading || options.length ? (
        picker
      ) : (
        <p className={styles.help}>
          No other integrations here are listed for reuse.
        </p>
      )}
      {!loading && (showAll || suggested.length < available.length) && (
        <Checkbox
          label="Show all integrations"
          description="Includes ones not listed for reuse. Check with the owner before adding one."
          checked={showAll}
          disabled={disabled}
          onCheckedChange={setShowAll}
        />
      )}
    </>
  );
}

function SubscriptionDialog({
  channelId,
  channelName,
  session,
  action,
  directory,
  canManage,
  readOnly,
  onClose,
  onSuccess,
}: Channel & {
  action: Action;
  directory: Directory;
  canManage: boolean;
  readOnly: string;
  onClose: () => void;
  onSuccess: (announcement: string) => void;
}) {
  const { integrations, subscriptions, identity, archiveState } = directory;
  const original = action.kind === "add" ? undefined : action.subscription;
  const adding = !original;
  const [picked, setPicked] = useState(original?.agent);
  const integration = integrations?.find((entry) => entry.agent === picked);
  const source = picked ? identity(picked, integration?.name, true) : undefined;
  const provider = managedProvider(session, picked);
  const [draft, setDraft] = useState(() =>
    filterDraft(original?.filter, provider ?? providerHint(integration?.name)),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [edited, setEdited] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const policy = useAddPolicy(session, adding ? picked : undefined);
  const members = session.memberAdministration;
  const alreadyMember =
    !!picked && !!members.snapshot(channelId).authority.roles[picked];
  const blocked = !alreadyMember && policy === "nobody";
  const filter = draftFilter(draft).trim();
  const changed = filter !== original?.filter.trim();
  const current = subscriptions.find((entry) => entry.agent === picked);
  // Keep the draft while a roster/profile refresh or a relay echo updates the list.
  // A competing change must not be overwritten by a stale dialog.
  const conflict =
    !busy &&
    picked &&
    (original
      ? current?.id !== original.id &&
        "This integration changed. Reopen it to review the latest filters."
      : current
        ? "This integration is already in the channel."
        : (!integration || archiveState?.archived.includes(picked)) &&
          "This integration is no longer available.");
  const problem = !busy && (readOnly || conflict || error);
  const locked = busy || !canManage || !!conflict;
  useEffect(() => {
    if (problem) alert.current?.scrollIntoView?.({ block: "nearest" });
  }, [problem]);

  async function submit() {
    if (locked || !picked || !source) return;
    setBusy(true);
    setError("");
    try {
      if (action.kind === "remove") {
        // Revoke access first. A failed delete leaves the confirmation open for retry.
        await removeMember(members, channelId, picked);
        await removeSubscription(session, channelId, picked);
        onSuccess(`Removed ${source.name} from ${channelName}`);
      } else {
        await saveSubscription(
          session,
          channelId,
          picked,
          filter,
          original?.id,
        );
        onSuccess(
          adding
            ? `Added ${source.name} to ${channelName}`
            : `Updated ${source.name} in ${channelName}`,
        );
      }
    } catch (reason) {
      setError(message(reason));
      setBusy(false);
    }
  }
  const cancel = (
    <Button disabled={busy} onClick={onClose}>
      Cancel
    </Button>
  );
  const feedback = problem && (
    <p ref={alert} role="alert" className={styles.error}>
      {problem}
    </p>
  );
  if (action.kind === "remove") {
    return (
      <AlertDialog
        title={`Remove ${source?.name} from ${channelName}?`}
        description="The sender will leave the channel and stop posting. Existing messages will stay."
        pending={busy}
        onClose={onClose}
        actions={
          <>
            {cancel}
            <Button
              variant="destructive"
              loading={busy}
              disabled={locked}
              onClick={() => void submit()}
            >
              Remove integration
            </Button>
          </>
        }
      >
        {feedback}
      </AlertDialog>
    );
  }
  const editable = !!picked && !blocked;
  return (
    <Dialog
      open
      title={
        adding
          ? `Add integration to ${channelName}`
          : `Edit integration in ${channelName}`
      }
      initialFocus={() =>
        form.current?.querySelector<HTMLElement>(
          adding
            ? '[role="combobox"]'
            : draft.all && !draft.advanced
              ? '[role="checkbox"]'
              : 'input:not([aria-hidden="true"], [type="hidden"]), textarea, [data-variant="field"] [role="combobox"]',
        ) ?? null
      }
      footerGap="compact"
      preventClose={busy}
      onOpenChange={(open) => {
        if (open || busy) return;
        if (adding ? edited : changed) setConfirmDiscard(true);
        else onClose();
      }}
      actions={
        <>
          {cancel}
          {editable && (
            <Button
              variant="prominent"
              loading={busy}
              disabled={locked || !filter || !changed}
              onClick={() => void submit()}
            >
              {adding ? "Add to channel" : "Save changes"}
            </Button>
          )}
        </>
      }
    >
      <div ref={form} className={styles.subscriptionForm}>
        {adding ? (
          <IntegrationPicker
            {...directory}
            session={session}
            selected={picked}
            disabled={busy}
            onPick={(agent, name) => {
              setPicked(agent);
              setEdited(false);
              setDraft(
                filterDraft(
                  undefined,
                  managedProvider(session, agent) ?? providerHint(name),
                ),
              );
              setError("");
            }}
          />
        ) : (
          source && (
            <IntegrationRow
              source={source}
              name={integration?.name}
              provider={provider}
              owner={integration?.owner}
              viewer={session.viewer}
              identity={identity}
              showKey
            />
          )
        )}
        {adding && picked && (
          <div className={styles.paneHeader}>
            <p className={styles.help}>
              <OwnerName
                viewer={session.viewer}
                owner={integration?.owner}
                identity={identity}
              />
              {" · "}
              {abbreviatedPublicKey(picked)}
            </p>
            <p className={styles.hint}>
              {alreadyMember
                ? "This sender is already a channel member."
                : blocked
                  ? "This sender has disabled new invitations."
                  : policy === "owner_only" &&
                      session.viewer !== integration?.owner
                    ? "Only its owner, or someone they made an admin, can add this integration to more channels. Check with the owner first."
                    : "Adding this integration makes the sender a channel member."}
            </p>
          </div>
        )}
        {editable && (
          <>
            <FilterEditor
              key={picked}
              draft={draft}
              knownProvider={
                !!provider && (!draft.service || draft.service === provider)
              }
              disabled={locked}
              onChange={(next) => {
                setEdited(true);
                setDraft(next);
                setError("");
              }}
            />
            {filter && (
              <p className={styles.deliveryPreview} aria-live="polite">
                <BellIcon size={16} aria-hidden="true" />
                {describeDelivery(filter, channelName)}
              </p>
            )}
          </>
        )}
        {feedback}
      </div>
      {confirmDiscard && (
        <DiscardChanges
          description="Your changes to these channel filters won’t be saved."
          onKeep={() => setConfirmDiscard(false)}
          onDiscard={onClose}
        />
      )}
    </Dialog>
  );
}

function ChannelSubscriptions(channel: Channel) {
  const { session, channelId } = channel;
  const {
    status,
    error: syncError,
    subscriptions,
  } = useSubscriptions(session, channelId);
  const directory = useIntegrations(
    session,
    subscriptions.map((entry) => entry.agent),
  );
  const byAgent = new Map(
    directory.integrations?.map((item) => [item.agent, item]),
  );
  const identity = useIdentities(session, [
    ...subscriptions.map((entry) => entry.agent),
    ...(directory.integrations ?? []).map((entry) => entry.owner),
  ]);
  const { archives } = session;
  const archiveState = useSyncExternalStore(
    archives?.subscribe ?? unsubscribed,
    archives?.snapshot ?? noList,
  );
  useEffect(() => void archives?.ensure(), [archives]);
  const [action, setAction] = useState<Action>();
  const [announcement, setAnnouncement] = useState("");
  const members = session.memberAdministration;
  const roles = useSyncExternalStore(members.subscribe, () =>
    members.snapshot(channelId),
  );
  useEffect(() => {
    if (members.available) void members.refresh(channelId).catch(() => {});
  }, [members, channelId]);
  const inventory = status === "live" || status === "stale";
  // A refresh retains the last authority. Keep the actions mounted but disabled
  // until the new role is confirmed.
  const manager = members.available && roles.authority.canManage;
  const reusable = useReusable(
    session,
    manager && action?.kind === "add"
      ? directory.integrations
          ?.filter(
            // The picker lists the viewer's own either way, and never these.
            ({ agent, owner }) =>
              owner !== session.viewer &&
              managedProvider(session, agent) === undefined &&
              !archiveState?.archived.includes(agent) &&
              !subscriptions.some((entry) => entry.agent === agent),
          )
          .map(({ agent }) => agent)
      : undefined,
  );
  const canManage = manager && roles.status === "ready" && inventory;
  const readOnly = !members.available
    ? NO_MEMBER_CHANGES
    : roles.status === "error"
      ? "Couldn't check your role in this channel."
      : roles.status === "ready" && !manager
        ? "Only a channel manager can change this channel's integrations."
        : "";
  const rows = subscriptions
    .map((subscription) => {
      const integration = byAgent.get(subscription.agent);
      const source = identity(subscription.agent, integration?.name, true);
      const deleted = archiveState?.archived.includes(subscription.agent);
      return { subscription, integration, source, deleted };
    })
    .sort(
      (a, b) =>
        a.source.name.localeCompare(b.source.name) ||
        a.source.pubkey.localeCompare(b.source.pubkey),
    );

  const title = `Integrations in ${channel.channelName}`;
  if (status === "unsupported" || status === "restricted")
    return (
      <>
        <InlineHeader flush level={2} size="large" title={title} />
        <p role="status" className={styles.help}>
          {status === "unsupported"
            ? "This community can't list channel integrations."
            : "You can't read this channel's integrations."}
        </p>
      </>
    );
  return (
    <>
      <InlineHeader
        flush
        level={2}
        size="large"
        title={title}
        actions={
          manager &&
          (inventory || action) && (
            <Button
              variant="prominent"
              size="sm"
              disabled={!canManage}
              onClick={() => setAction({ kind: "add" })}
            >
              <PlusIcon size={16} aria-hidden="true" /> Add integration
            </Button>
          )
        }
      />
      <ErrorText>{syncError}</ErrorText>
      {status === "loading" && !rows.length ? (
        <LoadingRegion pending label="Loading integrations…">
          {null}
        </LoadingRegion>
      ) : rows.length ? (
        <ul className={styles.subscriptions} aria-label="Channel subscriptions">
          {rows.map(({ subscription, integration, source, deleted }) => (
            <li key={subscription.agent} className={styles.subscription}>
              <IntegrationRow
                source={source}
                name={integration?.name}
                provider={managedProvider(session, subscription.agent)}
                viewer={session.viewer}
                owner={integration?.owner}
                identity={identity}
              />
              {manager && (
                <div className={styles.subscriptionActions}>
                  {!deleted && (
                    <Button
                      size="sm"
                      disabled={!canManage}
                      onClick={() => setAction({ kind: "edit", subscription })}
                    >
                      Edit
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!canManage}
                    onClick={() => setAction({ kind: "remove", subscription })}
                  >
                    Remove
                  </Button>
                </div>
              )}
              <div className={styles.subscriptionSummary}>
                {deleted
                  ? "This integration was deleted and no longer posts."
                  : describeDelivery(subscription.filter, channel.channelName)}
                {!deleted && filterDraft(subscription.filter).advanced && (
                  <details>
                    <summary>Advanced filter</summary>
                    <code>{subscription.filter}</code>
                  </details>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : inventory && !syncError ? (
        <EmptyState
          frame="none"
          icon={<WebhooksLogoIcon size={28} />}
          title="No integrations yet"
          description={
            manager
              ? "Add a service to choose which updates appear here."
              : undefined
          }
        />
      ) : null}
      {readOnly && (
        <p role="status" className={styles.help}>
          {readOnly}
        </p>
      )}
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
      {action && (
        <SubscriptionDialog
          {...channel}
          directory={{
            ...directory,
            subscriptions,
            reusable,
            identity,
            archiveState,
          }}
          action={action}
          canManage={canManage}
          readOnly={readOnly}
          onClose={() => setAction(undefined)}
          onSuccess={(message) => {
            setAction(undefined);
            setAnnouncement(message);
          }}
        />
      )}
    </>
  );
}

function useSession(relay: RelayData, scope: string | undefined) {
  const connection = useRelayConnection(relay);
  return connection.status === "ready" &&
    !connection.cached &&
    connection.scope === scope
    ? connection
    : undefined;
}

function Panel({ channelContext, relay, host }: PanelProps & Services) {
  const connection = useSession(relay, channelContext?.scope);
  const gateway = useGateway(host, connection?.origin);
  return (
    <section className={styles.panel} aria-label="Channel integrations">
      {(!gateway || !connection || !channelContext) && (
        <InlineHeader flush level={2} size="large" title="Integrations" />
      )}
      {gateway === false ? (
        <p role="status" className={styles.help}>
          This community doesn't have a webhook gateway.
        </p>
      ) : connection && channelContext ? (
        gateway ? (
          <ChannelSubscriptions
            key={`${connection.scope}:${connection.generation}:${channelContext.channelId}`}
            session={connection.session}
            channelId={channelContext.channelId}
            channelName={
              channelContext.channelName
                ? `#${channelContext.channelName}`
                : "this channel"
            }
          />
        ) : (
          <p role="status" className={styles.help}>
            Checking for a webhook gateway…
          </p>
        )
      ) : (
        <p role="status" className={styles.help}>
          Connect to this channel to manage its integrations.
        </p>
      )}
    </section>
  );
}

function Launcher({
  context,
  pressed,
  toggle,
  available,
  relay,
  host,
}: ChannelLauncherProps & Services) {
  const connection = useSession(relay, context.scope);
  const list = useSyncExternalStore(
    connection?.session.channels.subscribeList ?? unsubscribed,
    connection?.session.channels.list ?? noList,
  );
  const gateway = useGateway(host, connection?.origin);
  const channel = list?.channels.find(
    (entry) => entry.id === context.channelId,
  );
  if (!connection || !gateway || !subscribable.has(channel?.channelType ?? ""))
    return null;
  return (
    <IconButton
      size="toolbar"
      icon={<WebhooksLogoIcon size={16} aria-hidden="true" />}
      aria-label="Integrations"
      title="Integrations"
      aria-expanded={pressed}
      onClick={(event) => {
        event.currentTarget.focus();
        if (available()) toggle(context.channelId);
      }}
    />
  );
}

export function channelSubscriptions(services: Services) {
  return {
    Panel: (props: PanelProps) => <Panel {...props} {...services} />,
    Launcher: (props: ChannelLauncherProps) => (
      <Launcher {...props} {...services} />
    ),
  };
}
