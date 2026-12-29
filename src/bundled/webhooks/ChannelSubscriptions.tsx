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
  CheckCircleIcon,
  BellIcon,
} from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { Header } from "../../shared/design-system/ui/Header";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { Combobox } from "../../shared/design-system/ui/Combobox";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import {
  abbreviatedPublicKey,
  canonicalPublicKey,
} from "../../shared/identity/public-key";
import { FilterEditor } from "./FilterEditor";
import { type GatewayHost, useGateway } from "./gateway";
import { OwnerName } from "./IdentityName";
import { IntegrationRow } from "./IntegrationRow";
import {
  ownerLabel,
  useIdentities,
  useIntegrations,
  useAddPolicy,
  isTestName,
} from "./integrations";
import { summarizeFilter } from "./filters";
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

const ADD = "+";
const NO_MEMBER_CHANGES =
  "This connection can't change channel members, so subscriptions can't be changed here.";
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
  return { status: snapshot.status, error: snapshot.error, subscriptions };
}

function ChannelSubscriptions({
  session,
  channelId,
  channelName,
}: {
  session: Session;
  channelName: string;
  channelId: string;
}) {
  const {
    status,
    error: syncError,
    subscriptions,
  } = useSubscriptions(session, channelId);
  const { integrations, error: lookupError } = useIntegrations(
    session,
    subscriptions.map((entry) => entry.agent),
  );
  const [selected, setSelected] = useState<string>();
  const [agent, setAgent] = useState("");
  const [filter, setFilter] = useState("");
  const [showTests, setShowTests] = useState(false);
  const [action, setAction] = useState<"edit" | "remove">();
  const [notice, setNotice] = useState("");
  const [focusPicker, setFocusPicker] = useState(false);
  const [form, setForm] = useState(0);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const formRef = useRef<HTMLElement>(null);
  const subscribed = new Set(subscriptions.map((entry) => entry.agent));
  const archives = session.archives;
  const archiveState = useSyncExternalStore(
    archives?.subscribe ?? unsubscribed,
    archives?.snapshot ?? noList,
  );
  const archivedAgents = new Set(archiveState?.archived);
  const archivePending =
    archiveState?.readAt === undefined &&
    (archiveState?.status === "idle" || archiveState?.status === "loading");
  const archiveError =
    archiveState?.status === "error" && archiveState.readAt === undefined;
  const inventory = status === "live" || status === "stale";
  const mine = (owner?: string) => !!owner && owner === session.viewer;
  const candidates = (
    archivePending || archiveError || !inventory ? [] : (integrations ?? [])
  )
    .filter(
      (entry) =>
        !subscribed.has(entry.agent) && !archivedAgents.has(entry.agent),
    )
    .sort(
      (a, b) =>
        Number(isTestName(a.name)) - Number(isTestName(b.name)) ||
        Number(mine(b.owner)) - Number(mine(a.owner)),
    );
  const available = candidates.filter(
    (entry) => showTests || !isTestName(entry.name),
  );
  const identity = useIdentities(session, [
    ...subscriptions.map((entry) => entry.agent),
    ...(integrations ?? []).map((entry) => entry.owner),
  ]);
  const describe = (pubkey: string) =>
    integrations?.find((entry) => entry.agent === pubkey);
  // Only a source profile's name labels an integration, so sources without
  // one stay apart by their key.
  const sourceOf = (pubkey: string) =>
    identity(pubkey, describe(pubkey)?.name, true);
  const current =
    subscriptions.find((entry) => entry.agent === selected) ??
    (selected === ADD ? undefined : subscriptions[0]);
  const adding = !current;
  const choice = available.find((entry) => entry.agent === agent);
  const chosen = current?.agent ?? choice?.agent ?? "";
  const policy = useAddPolicy(session, adding ? choice?.agent : undefined);
  const dirty = current ? filter.trim() !== current.filter : true;
  const members = session.memberAdministration;
  const roles = useSyncExternalStore(members.subscribe, () =>
    members.snapshot(channelId),
  );
  useEffect(() => {
    if (members.available) void members.refresh(channelId).catch(() => {});
  }, [members, channelId]);
  const canManage =
    members.available && roles.status === "ready" && roles.authority.canManage;
  const alreadyMember =
    roles.status === "ready" && !!roles.authority.roles[chosen];
  const blocked = !alreadyMember && policy === "nobody";
  const nameCounts = new Map<string, number>();
  const options = available.map((entry) => {
    const source = identity(entry.agent, entry.name, true);
    nameCounts.set(source.name, (nameCounts.get(source.name) ?? 0) + 1);
    return {
      key: entry.agent,
      source,
      entry,
      label: `${source.name} (${ownerLabel(session.viewer, entry.owner, identity)})`,
    };
  });
  const selectedOption = options.find((item) => item.key === chosen);

  function optionRow(item: (typeof options)[number], compact = false) {
    return (
      <IntegrationRow
        source={item.source}
        name={item.entry.name}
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

  const readOnly = !members.available
    ? NO_MEMBER_CHANGES
    : roles.status === "ready"
      ? "Only a channel manager can change this channel's subscriptions."
      : roles.status === "error"
        ? "Couldn't check your role in this channel."
        : "Checking your role in this channel…";

  useEffect(() => {
    if (adding) void archives?.refresh();
  }, [adding, archives]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a different subscription resets the form even when its filter is the same.
  useEffect(() => {
    setFilter(current?.filter ?? "");
    setForm((count) => count + 1);
    setError("");
    setAction(undefined);
  }, [current?.agent, current?.filter, choice?.agent]);

  useEffect(() => {
    if (!focusPicker || !adding || !available.length) return;
    const picker =
      formRef.current?.querySelector<HTMLElement>('[role="combobox"]');
    if (picker) {
      picker.focus();
      setFocusPicker(false);
    }
  }, [focusPicker, adding, available.length]);

  async function run(key: string, work: () => Promise<void>) {
    setBusy(key);
    setNotice("");
    setError("");
    try {
      await work();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setBusy(undefined);
    }
  }

  async function save() {
    const target = chosen;
    const saved = await run("save", async () => {
      let added = false;
      if (adding) {
        if (!session.memberAdministration.available)
          throw new Error(NO_MEMBER_CHANGES);
        writer(session);
        added = await addMember(
          session.memberAdministration,
          channelId,
          target,
        );
      }
      try {
        await ensureSubscription(session, channelId, target, filter.trim(), {
          adding,
        });
      } catch (reason) {
        const message =
          reason instanceof Error ? reason.message : String(reason);
        if (added && reason instanceof SubscriptionUnconfirmed)
          throw new Error(
            `${message} The integration stays in the channel's members in case the subscription went through; check this channel's subscriptions before removing it.`,
          );
        // Another manager may have subscribed the same agent meanwhile; its
        // membership then belongs to their subscription.
        if (
          added &&
          !(await stillSubscribed(session, channelId, target).catch(
            () => false,
          ))
        )
          await removeMember(
            session.memberAdministration,
            channelId,
            target,
          ).catch(() => {
            throw new Error(
              `${message} Removing the integration from the channel also failed; remove it from the channel's members.`,
            );
          });
        throw reason;
      }
    });
    if (saved) {
      setAction(undefined);
      setNotice(
        adding
          ? `Subscribed. Check ${channelName} after the next matching event.`
          : "Filter saved.",
      );
    }
    if (saved && adding) {
      setAgent("");
      setSelected(target);
    }
  }

  async function remove(target: string) {
    const removed = await run(target, async () => {
      if (!session.memberAdministration.available)
        throw new Error(NO_MEMBER_CHANGES);
      // Revoke access first: a failed delete keeps the row, and its Unsubscribe, to retry.
      await removeMember(session.memberAdministration, channelId, target);
      await removeSubscription(session, channelId, target);
    });
    if (removed && current?.agent === target) {
      setSelected(undefined);
      setNotice(`Unsubscribed from ${sourceOf(target).name}.`);
    }
  }

  function startAdding() {
    setSelected(ADD);
    setFocusPicker(true);
    setNotice("");
    setAction(undefined);
  }

  function cancel() {
    setAction(undefined);
    setFilter(current?.filter ?? "");
    setForm((count) => count + 1);
    setNotice("");
    setError("");
  }

  if (status === "unsupported")
    return (
      <p role="status" className={styles.help}>
        This community can't list channel subscriptions.
      </p>
    );
  if (status === "restricted")
    return (
      <p role="status" className={styles.help}>
        You can't read this channel's subscriptions.
      </p>
    );
  return (
    <div className={styles.subscriptions}>
      <nav
        aria-label="Subscriptions"
        className={
          !subscriptions.length && inventory && !syncError
            ? "sr-only"
            : styles.list
        }
      >
        <h3 className={styles.listTitle}>
          {status === "loading"
            ? "Subscriptions"
            : `${subscriptions.length} ${subscriptions.length === 1 ? "subscription" : "subscriptions"}`}
        </h3>
        {status === "loading" ? (
          <p role="status" className={styles.empty}>
            Loading subscriptions…
          </p>
        ) : (
          <ul>
            {subscriptions.map((subscription) => {
              const integration = describe(subscription.agent);
              const source = sourceOf(subscription.agent);
              const active = current?.agent === subscription.agent;
              return (
                <li key={subscription.agent}>
                  <button
                    type="button"
                    className={styles.row}
                    aria-current={active || undefined}
                    disabled={!!busy}
                    onClick={() => {
                      setSelected(subscription.agent);
                      setNotice("");
                    }}
                  >
                    <IntegrationRow
                      source={source}
                      name={integration?.name}
                      viewer={session.viewer}
                      owner={integration?.owner}
                      identity={identity}
                      summary={summarizeFilter(subscription.filter)}
                    />
                  </button>
                </li>
              );
            })}
            {canManage && !adding && (
              <li>
                <button
                  type="button"
                  className={styles.row}
                  data-add=""
                  aria-current={adding || undefined}
                  disabled={!!busy}
                  onClick={startAdding}
                >
                  + Add subscription
                </button>
              </li>
            )}
          </ul>
        )}
        {syncError && (
          <p role="alert" className={styles.error}>
            {syncError}
          </p>
        )}
      </nav>

      <section
        ref={formRef}
        aria-label={adding ? "Add subscription" : "Subscription detail"}
        className={styles.form}
        data-first={subscriptions.length === 0 || undefined}
      >
        {notice && (
          <p className={styles.notice} role="status">
            <CheckCircleIcon size={17} aria-hidden="true" />
            {notice}
          </p>
        )}
        {adding && !canManage ? (
          <p role="status" className={styles.help}>
            {readOnly}
          </p>
        ) : adding ? (
          <>
            <header className={styles.paneHeader}>
              <h3 className={styles.paneTitle}>Add subscription</h3>
              {!choice && (
                <p className={styles.help}>
                  Choose an existing integration. No URL or secret needed.
                </p>
              )}
            </header>
            {archiveError ? (
              <>
                <p role="alert" className={styles.error}>
                  Couldn't load archived integrations.
                </p>
                <Button
                  variant="subtle"
                  onClick={() => void archives.refresh()}
                >
                  Retry
                </Button>
              </>
            ) : !integrations || archivePending || !inventory ? (
              <p role="status" className={styles.help}>
                {lookupError || "Loading integrations…"}
              </p>
            ) : candidates.length ? (
              <>
                {available.length > 0 && (
                  <Combobox.Root
                    items={options}
                    value={selectedOption ?? null}
                    disabled={!!busy}
                    itemToStringLabel={(item) => item.label}
                    itemToStringValue={(item) => item.key}
                    isItemEqualToValue={(a, b) => a.key === b.key}
                    filter={(item, query) =>
                      item.label
                        .toLowerCase()
                        .includes(query.trim().toLowerCase()) ||
                      abbreviatedPublicKey(item.key)?.includes(query.trim()) ===
                        true ||
                      canonicalPublicKey(item.key)?.includes(query.trim()) ===
                        true
                    }
                    autoHighlight
                    onValueChange={(item) => {
                      if (item) {
                        setAgent(item.key);
                        setNotice("");
                      }
                    }}
                  >
                    <Combobox.Trigger label="Integration" disabled={!!busy}>
                      {selectedOption
                        ? optionRow(selectedOption, true)
                        : "Choose an integration"}
                    </Combobox.Trigger>
                    <Combobox.Popup
                      search
                      empty="No matching integrations."
                      size="compact"
                    >
                      <Combobox.List>
                        {(item: (typeof options)[number]) => (
                          <Combobox.Item
                            key={item.key}
                            aria-label={item.label}
                            value={item}
                          >
                            {optionRow(item)}
                          </Combobox.Item>
                        )}
                      </Combobox.List>
                    </Combobox.Popup>
                  </Combobox.Root>
                )}
                {candidates.some((entry) => isTestName(entry.name)) && (
                  <Checkbox
                    label="Show tests"
                    size="sm"
                    checked={showTests}
                    disabled={!!busy}
                    onCheckedChange={(checked) => {
                      if (!checked && isTestName(choice?.name)) setAgent("");
                      setShowTests(checked);
                    }}
                  />
                )}
                {!available.length && (
                  <p className={styles.help}>
                    Only live tests are available. Ask the service admin to
                    connect a reusable integration.
                  </p>
                )}
                {choice && (
                  <p className={styles.hint}>
                    {isTestName(choice.name) &&
                      "This is a live test. Its owner may delete it. "}
                    {alreadyMember
                      ? "This agent is already a channel member."
                      : blocked
                        ? "This agent has disabled new invitations."
                        : policy === "owner_only" && !mine(choice.owner)
                          ? "Invitations are restricted. Check with the agent’s owner or a Buzz admin first."
                          : "Subscribing adds this agent as a channel member. Choose a sender you trust."}
                  </p>
                )}
              </>
            ) : (
              <p className={styles.help}>
                {subscriptions.length
                  ? "No other integrations are available to subscribe to."
                  : "No integrations yet. Ask the service admin to connect one on the Webhooks page."}
              </p>
            )}
          </>
        ) : (
          <header className={styles.paneHeader}>
            <h3 className={styles.paneTitle}>{sourceOf(current.agent).name}</h3>
            <p className={styles.hint}>
              <OwnerName
                viewer={session.viewer}
                owner={describe(current.agent)?.owner}
                identity={identity}
              />{" "}
              · {abbreviatedPublicKey(current.agent)}
            </p>
          </header>
        )}
        {current && !canManage && (
          <p role="status" className={styles.help}>
            {readOnly}
          </p>
        )}
        {current && action === "remove" && canManage ? (
          <>
            <p>
              Remove {sourceOf(current.agent).name} from {channelName} and stop
              future posts? Existing messages will stay.
            </p>
            <div className={styles.buttons}>
              <Button variant="subtle" disabled={!!busy} onClick={cancel}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                loading={busy === current.agent}
                disabled={!!busy}
                onClick={() => void remove(current.agent)}
              >
                Remove subscription
              </Button>
            </div>
          </>
        ) : current && action !== "edit" && canManage ? (
          <>
            <p className={styles.help}>{summarizeFilter(current.filter)}</p>
            <div className={styles.buttons}>
              <Button
                variant="subtle"
                disabled={!!busy}
                onClick={() => {
                  setAction("edit");
                  setNotice("");
                }}
              >
                Edit filter
              </Button>
              <Button
                variant="outline"
                disabled={!!busy}
                onClick={() => {
                  setAction("remove");
                  setNotice("");
                }}
              >
                Unsubscribe
              </Button>
            </div>
          </>
        ) : (
          (current || (canManage && choice && !blocked)) && (
            <>
              <FilterEditor
                key={`${chosen}:${form}`}
                value={filter}
                disabled={!!busy || !canManage}
                onChange={(value) => {
                  setNotice("");
                  setFilter(value);
                }}
              />
              {filter.trim() && (
                <div className={styles.callout}>
                  <h4 className={styles.deliveryTitle}>
                    <BellIcon size={16} aria-hidden="true" />
                    {channelName}
                  </h4>
                  <p className={styles.help}>
                    {summarizeFilter(filter.trim())}
                  </p>
                </div>
              )}
              {canManage && (
                <div className={styles.buttons}>
                  {current && (
                    <Button variant="subtle" disabled={!!busy} onClick={cancel}>
                      Cancel
                    </Button>
                  )}
                  <Button
                    variant="prominent"
                    loading={busy === "save"}
                    disabled={!!busy || !chosen || !dirty || !filter.trim()}
                    onClick={() => void save()}
                  >
                    {adding ? "Subscribe" : "Save filter"}
                  </Button>
                </div>
              )}
            </>
          )
        )}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </section>
    </div>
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
    <section className={styles.panel} aria-label="Webhook subscriptions">
      <Header
        title={
          channelContext?.channelName
            ? `Webhooks in #${channelContext.channelName}`
            : "Webhooks"
        }
      />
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
          Connect to this channel to manage its webhooks.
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
      aria-label="Webhooks"
      title="Webhooks"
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
