import {
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Host } from "../../features/host/service";
import { useRelayConnection } from "../../features/relay/react";
import type { RelayData } from "../../features/relay/service";
import type { RelaySession } from "../../features/relay/session";
import {
  CheckIcon,
  PlusIcon,
  WebhooksLogoIcon,
} from "../../shared/design-system/icons";
import { Radio, RadioGroup } from "../../shared/design-system/ui/RadioGroup";
import { EmptyState } from "../../shared/design-system/ui/EmptyState";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { SetupProgress, ChannelGuide, ProviderGuide } from "./SetupGuide";
import { Button } from "../../shared/design-system/ui/Button";
import { Field } from "../../shared/design-system/ui/Field";
import { Header, InlineHeader } from "../../shared/design-system/ui/Header";
import { Input } from "../../shared/design-system/ui/Input";
import { LoadingRegion } from "../../shared/design-system/ui/LoadingRegion";
import { Select } from "../../shared/design-system/ui/Select";
import { CopyLabel, useCopyFeedback } from "../../shared/CopyFeedback";
import type { AgentKeys } from "./agent-keys";
import type { CreateTrigger } from "./create-trigger";
import {
  TestChannel,
  useChannelTest,
  resumeChannelTests,
  savedTests,
} from "./TestChannel";
import { ErrorText, message } from "./fields";
import { MessageDataPreview } from "./MessageDataPreview";
import { ExpressionFields } from "./ExpressionFields";
import { ReuseSwitch } from "./ReuseSwitch";
import {
  configureBody,
  type DeliveryMode,
  type Expressions,
  type GatewayIntegration,
  expressionsBody,
  gatewayMessage,
  gatewayAdvertised,
  httpsOrigin,
  type IntegrationSettings,
  integrationSettings,
  listGatewayIntegrations,
  listGatewayProviders,
  notApplied,
  secretBody,
  staleRevision,
  type UpdateBehaviour,
  useGateway,
} from "./gateway";
import {
  type Integration,
  latestIntegrationSources,
  saveAddPolicy,
  rememberProviders,
  useChannelNames,
  useIdentities,
  useOwners,
} from "./integrations";
import { IntegrationRow, ProviderMark } from "./IntegrationRow";
import { describeDelivery } from "./filters";
import {
  type CreationProvider,
  DEFAULT_EXPRESSIONS,
  isVendor,
  legacySecretRequired,
  providerFor,
  providersForCreation,
  type WebhookProvider,
} from "./providers";
import { parseSubscription, SUBSCRIPTION_TYPE } from "./subscriptions";
import styles from "./Webhooks.module.css";

type Session = RelaySession;
type Gateway = NonNullable<Host["webhookGateway"]>;
type Services = Readonly<{
  relay: RelayData;
  host: Pick<
    Host,
    "prepareRemoteAgentAuthorization" | "writeClipboardText" | "webhookGateway"
  >;
  keys: AgentKeys;
  create: CreateTrigger;
}>;
type Shared = Readonly<{
  gateway: Gateway;
  host: Services["host"];
  keys: AgentKeys;
}>;

type Progress = {
  registration?: { name: string; key: string };
  agent?: string;
  attested?: boolean;
  shareError?: string;
  sent?: Record<string, unknown> | undefined;
};

type Registered = Readonly<{
  integrationId: string;
  agent: string;
  name: string;
  url: string;
  revision: number;
}>;

type DeleteTarget = Pick<Registered, "integrationId" | "agent" | "name"> & {
  channels?: number | undefined;
};
const CREATE = "+";
const ARCHIVE_ERROR = "Couldn't check which integrations are archived.";
const OWNERS_ERROR = "Couldn't check who owns these integrations.";
const unsubscribed = () => () => {};
const noArchives = () => undefined;

function secretDescription(
  provider: WebhookProvider,
  reset: boolean,
  saved: boolean,
) {
  if (provider.id === "buildkite") {
    if (!reset) return "Paste the webhook token from Buildkite.";
    if (saved) return;
    return "Enable HMAC signatures in Buildkite and select only build.finished. Paste the webhook token here. Saving replaces the current secret immediately.";
  }
  const vendor = isVendor(provider);
  if (reset)
    return `${vendor ? `Paste the new secret from ${provider.name}.` : "Paste the new secret your sender signs its requests with."} Saving replaces the current secret immediately.`;
  return vendor
    ? `Paste the secret ${provider.name} shows after you create the subscription.`
    : "Paste the secret your sender signs its requests with.";
}

function Secret({
  gateway,
  relay,
  provider,
  integrationId,
  initialRevision,
  onSaved,
  reset = false,
}: {
  gateway: Gateway;
  relay: string;
  provider: WebhookProvider;
  integrationId: string;
  initialRevision?: number | undefined;
  onSaved?: ((settings: unknown) => void) | undefined;
  reset?: boolean;
}) {
  const [editing, setEditing] = useState(!reset);
  const [revision, setRevision] = useState(initialRevision);
  const [secret, setSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const pending = useRef<ReturnType<typeof secretBody>>(undefined);

  function close() {
    pending.current = undefined;
    setSecret("");
    setError("");
    setEditing(false);
  }

  async function save() {
    const value = secret.trim();
    if (saving || !value) return;
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      if (pending.current?.secret !== value)
        pending.current = secretBody((revision ?? 1) + 1, value);
      let result: Record<string, unknown>;
      try {
        result = await gateway.putIntegrationSecret(
          relay,
          integrationId,
          pending.current,
        );
      } catch (reason) {
        const current = staleRevision(reason);
        // The owner list can omit the revision; a confirmed refusal names it for the first save.
        if (revision !== undefined || current === undefined) throw reason;
        setRevision(current);
        pending.current = secretBody(current + 1, value);
        result = await gateway.putIntegrationSecret(
          relay,
          integrationId,
          pending.current,
        );
      }
      setRevision(pending.current.revision);
      pending.current = undefined;
      setSecret("");
      setSaved(true);
      onSaved?.({ revision: result.revision, config: result });
      if (reset) setEditing(false);
    } catch (reason) {
      const current = staleRevision(reason);
      if (current !== undefined) {
        pending.current = undefined;
        if (reset) setRevision(current);
        setError(
          reset
            ? "This integration changed elsewhere. Review the new secret and select Save secret again."
            : "This integration changed somewhere else after it was created. The secret wasn't saved, so that change isn't overwritten.",
        );
      } else setError(gatewayMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  const savedMessage = saved && (
    <p role={reset ? "status" : undefined} className={styles.help}>
      Secret saved. It can't be read back.
    </p>
  );
  if (!editing)
    return (
      <>
        <div className={styles.buttons}>
          <Button
            variant="subtle"
            onClick={() => {
              setRevision(
                (current) =>
                  Math.max(current ?? 0, initialRevision ?? 0) || undefined,
              );
              setSaved(false);
              setEditing(true);
            }}
          >
            Reset secret
          </Button>
        </div>
        {savedMessage}
      </>
    );
  return (
    <>
      <Field
        label={reset ? "New signing secret" : "Signing secret"}
        description={secretDescription(provider, reset, saved)}
      >
        <Input
          type="password"
          autoComplete="off"
          value={secret}
          disabled={saving}
          onValueChange={setSecret}
        />
      </Field>
      <div className={styles.buttons}>
        {reset && (
          <Button variant="subtle" disabled={saving} onClick={close}>
            Cancel
          </Button>
        )}
        <Button
          variant="prominent"
          loading={saving}
          disabled={saving || !secret.trim()}
          onClick={() => void save()}
        >
          Save secret
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
      {savedMessage}
    </>
  );
}

function sameExpressions(left: Expressions, right: Expressions) {
  return (
    left.channel === right.channel &&
    left.message === right.message &&
    left.messageData === right.messageData &&
    left.groupId === right.groupId
  );
}

function EditExpressions({
  gateway,
  relay,
  id,
  provider,
  settings,
  onSaved,
  reload,
}: {
  gateway: Gateway;
  relay: string;
  id: string;
  provider: string;
  settings: IntegrationSettings;
  onSaved: (settings: unknown) => void;
  reload: () => Promise<IntegrationSettings>;
}) {
  const [draft, setDraft] = useState<IntegrationSettings>();
  const [base, setBase] = useState<IntegrationSettings>();
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const pending = useRef<ReturnType<typeof expressionsBody>>(undefined);

  async function save(current: IntegrationSettings) {
    if (busy || conflict) return;
    // Saving the secret moves the revision without touching the expressions,
    // so an edit begun before it still applies to the newer revision.
    const revision =
      base && sameExpressions(base.expressions, settings.expressions)
        ? Math.max(current.revision, settings.revision)
        : current.revision;
    pending.current ??= expressionsBody(revision + 1, current.expressions);
    const body = pending.current;
    setBusy(true);
    setError("");
    try {
      const result = await gateway.putIntegration(relay, id, body);
      const next = { revision: result.revision, config: result };
      if (
        result.id !== id ||
        result.revision !== body.revision ||
        !integrationSettings(next)
      )
        throw new Error("The gateway couldn't confirm the saved settings.");
      onSaved(next);
      pending.current = undefined;
      setDraft(undefined);
      setSaved(true);
    } catch (reason) {
      if (staleRevision(reason) !== undefined) {
        pending.current = undefined;
        setConflict(true);
        setError(
          "This integration changed elsewhere. Reload its settings before editing again.",
        );
      } else {
        if (notApplied(reason)) pending.current = undefined;
        setError(gatewayMessage(reason));
      }
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    setBusy(true);
    setError("");
    try {
      const reloaded = await reload();
      setDraft(reloaded);
      setBase(reloaded);
      setConflict(false);
    } catch (reason) {
      setError(gatewayMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  if (!draft)
    return (
      <>
        <div className={styles.buttons}>
          <Button
            variant="subtle"
            onClick={() => {
              setSaved(false);
              setDraft(settings);
              setBase(settings);
            }}
          >
            Edit expressions
          </Button>
        </div>
        {saved && (
          <p role="status" className={styles.help}>
            Expressions saved.
          </p>
        )}
      </>
    );

  const callerSelects = draft.mode === "caller_selects_channel";
  const locked = busy || conflict || !!pending.current;
  return (
    <>
      <ExpressionFields
        provider={provider}
        mode={draft.mode}
        behaviour={draft.action}
        expressions={draft.expressions}
        disabled={locked}
        onChange={(expressions) => setDraft({ ...draft, expressions })}
      />
      <div className={styles.buttons}>
        <Button
          variant="subtle"
          disabled={busy || !!pending.current}
          onClick={() => {
            setDraft(undefined);
            setConflict(false);
            setError("");
          }}
        >
          Cancel
        </Button>
        {conflict ? (
          <Button
            variant="prominent"
            loading={busy}
            disabled={busy}
            onClick={() => void refresh()}
          >
            Reload settings
          </Button>
        ) : (
          <Button
            variant="prominent"
            loading={busy}
            disabled={
              busy || (callerSelects && !draft.expressions.channel.trim())
            }
            onClick={() => void save(draft)}
          >
            {pending.current && !busy ? "Retry save" : "Save expressions"}
          </Button>
        )}
      </div>
      <ErrorText>{error}</ErrorText>
    </>
  );
}

function WebhookUrl({
  url,
  copyText,
}: {
  url: string;
  copyText: Services["host"]["writeClipboardText"];
}) {
  const { copied, failed, copy, status } = useCopyFeedback({
    reportsRefusal: true,
  });

  return (
    <>
      <div className={styles.url}>
        <Input
          aria-label="Webhook URL"
          value={url}
          readOnly
          onFocus={(event) => event.currentTarget.select()}
        />
        {copyText && (
          <Button
            variant="subtle"
            aria-label="Copy webhook URL"
            onClick={() => void copy(() => copyText(url))}
          >
            <CopyLabel label="Copy" copied={copied} failed={failed} />
          </Button>
        )}
        {copyText && status}
      </div>
      <ErrorText>
        {failed && "Couldn't copy. Select the URL and copy it."}
      </ErrorText>
    </>
  );
}

// `connect` keeps the meaning it has in versions without discovery: whether the
// secret is already saved follows the provider's legacy policy. The other two
// record a gateway policy that differs from it.
const SETUP_STEPS = [
  "connect",
  "connect-signed",
  "connect-secret",
  "verify",
] as const;
type SetupStep = (typeof SETUP_STEPS)[number];

function connectStep({ id, secretRequired }: CreationProvider): SetupStep {
  if (secretRequired === legacySecretRequired(id)) return "connect";
  return secretRequired ? "connect-signed" : "connect-secret";
}

function needsSecret(step: SetupStep, providerId: string) {
  return (
    step === "connect-secret" ||
    (step === "connect" && !legacySecretRequired(providerId))
  );
}

// Only the step lives on this device. Read the URL and settings from the gateway.
function setupKey(relay: string, viewer: string, id: string) {
  return JSON.stringify(["buzz.webhooks.setup", relay, viewer, id]);
}

function readSetup(relay: string, viewer: string | undefined, id: string) {
  if (!viewer) return;
  try {
    const step = localStorage.getItem(setupKey(relay, viewer, id));
    return SETUP_STEPS.find((known) => known === step);
  } catch {
    // Storage may be disabled.
  }
}

function saveSetup(
  relay: string,
  viewer: string | undefined,
  id: string,
  step: SetupStep | undefined,
) {
  if (!viewer) return;
  try {
    const key = setupKey(relay, viewer, id);
    if (step) localStorage.setItem(key, step);
    else localStorage.removeItem(key);
  } catch {
    // Setup can still finish in this session.
  }
}

// Recover on reconnect even when the user never opens Settings. The regular
// owner-list read in Settings also retries if the startup read failed.
export function recoverWebhookTests({
  relay,
  host,
}: Pick<Services, "relay" | "host">) {
  let checked: Session | undefined;
  let disposed = false;
  function sync() {
    const connection = relay.snapshot();
    if (
      connection.status !== "ready" ||
      connection.cached ||
      !connection.origin ||
      !connection.viewer ||
      checked === connection.session
    )
      return;
    const { session, viewer } = connection;
    checked = session;
    const origin = httpsOrigin(connection.origin);
    if (!savedTests(origin, viewer).length) return;
    const gateway = host.webhookGateway;
    if (!gateway) return;
    const signal = session.lifetimeSignal;
    void gatewayAdvertised(host, origin)
      .then(async (available) => {
        if (!available || disposed || signal.aborted) return;
        const entries = await listGatewayIntegrations(
          gateway.listIntegrations,
          origin,
          signal,
        );
        if (disposed || signal.aborted || checked !== session) return;
        rememberProviders(session, entries);
        session.channels.ensureList();
        resumeChannelTests(session, origin, entries, (id) =>
          saveSetup(origin, viewer, id, undefined),
        );
      })
      .catch(() => {
        // Leave the checkpoint intact for the next owner-list read.
      });
  }
  const unsubscribe = relay.subscribe(sync);
  sync();
  return () => {
    disposed = true;
    unsubscribe();
  };
}

function Setup({
  registered,
  provider,
  session,
  gateway,
  relay,
  copyText,
  mode,
  expressions,
  initialStep,
  onSaved,
  onDone,
  requestDelete,
}: {
  registered: Registered;
  provider: WebhookProvider;
  session: Session;
  gateway: Gateway;
  relay: string;
  copyText: Services["host"]["writeClipboardText"];
  mode: DeliveryMode;
  expressions: Expressions;
  initialStep: SetupStep;
  onSaved: (settings: unknown) => void;
  onDone: () => void;
  requestDelete: (target: DeleteTarget) => void;
}) {
  const [verify, setVerify] = useState(initialStep === "verify");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const id = registered.integrationId;
  const channelTest = useChannelTest(
    session,
    relay,
    mode === "channel_subscriptions" ? registered.agent : undefined,
    id,
  );
  const verified = !!channelTest?.post;
  const viewer = session.viewer;
  function advance() {
    saveSetup(relay, viewer, id, "verify");
    setVerify(true);
    heading.current?.focus();
  }
  function finish() {
    saveSetup(relay, viewer, id, undefined);
    onDone();
  }
  return (
    <>
      <SetupProgress step={verified ? 3 : verify ? 2 : 1} />
      <header className={styles.paneHeader}>
        <h3 ref={heading} tabIndex={-1} className={styles.paneTitle}>
          {verify
            ? verified
              ? "Delivery verified"
              : "Check the first delivery"
            : `Connect ${provider.name === "Custom" ? "your sender" : provider.name}`}
        </h3>
        <p className={styles.deliveryTitle}>
          <CheckIcon size={16} aria-hidden="true" />
          <span role="status">Integration created</span> · {registered.name}
        </p>
        {verify && !verified && (
          <p className={styles.verifyReminder}>
            Make sure you finish creating the webhook in{" "}
            <strong>
              {isVendor(provider) ? provider.name : "your service"}
            </strong>{" "}
            before testing, or events won't arrive.
          </p>
        )}
      </header>
      {!verify ? (
        <>
          <section aria-label="Delivery" className={styles.delivery}>
            <h4 className={styles.sectionTitle}>Webhook URL</h4>
            <WebhookUrl url={registered.url} copyText={copyText} />
            <ProviderGuide provider={provider} />
          </section>
          {needsSecret(initialStep, provider.id) ? (
            <Secret
              gateway={gateway}
              relay={relay}
              provider={provider}
              integrationId={registered.integrationId}
              initialRevision={registered.revision}
              onSaved={(saved) => {
                onSaved(saved);
                advance();
              }}
            />
          ) : (
            <div className={styles.buttons}>
              <Button variant="prominent" onClick={advance}>
                Continue to verification
              </Button>
            </div>
          )}
          <div className={styles.buttons}>
            <Button variant="subtle" onClick={finish}>
              View integration
            </Button>
            <Button variant="subtle" onClick={() => requestDelete(registered)}>
              Delete integration
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className={styles.help}>Secret saved. It can't be read back.</p>
          {mode === "channel_subscriptions" ? (
            <>
              {channelTest && (
                <TestChannel
                  test={channelTest}
                  session={session}
                  agent={registered.agent}
                  provider={provider.id}
                  onVerified={() => saveSetup(relay, viewer, id, undefined)}
                />
              )}
              <ChannelGuide name={registered.name} />
            </>
          ) : (
            <p className={styles.help}>
              Send an event to a channel the sender has joined. Check for a
              message there. The provider chooses the destination, so channel
              filters won’t apply.
            </p>
          )}
          {!channelTest && expressions.messageData.trim() && (
            <MessageDataPreview
              provider={provider.id}
              expression={expressions.messageData}
              example
            />
          )}
          <div className={styles.buttons}>
            <Button variant="subtle" onClick={finish}>
              View integration
            </Button>
          </div>
        </>
      )}
    </>
  );
}

type CreateProps = Shared & {
  active: boolean;
  community: string;
  session: Session;
  openDetail: (id: string) => void;
  requestDelete: (target: DeleteTarget) => void;
  onRegistered: (id: string) => void;
  onSecretSaved: (id: string, settings: unknown) => void;
};

/** Load once per draft. Switching panes preserves the form and its provider
 * policy, including an in-flight registration that might need a retry. */
function CreateIntegration({
  pane,
  ...props
}: CreateProps & { pane: RefObject<HTMLElement | null> }) {
  const { gateway, community } = props;
  const [pending, setPending] = useState(true);
  const [result, setResult] = useState<
    { providers: readonly CreationProvider[] } | { error: string }
  >();
  const problem = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pending) return;
    let live = true;
    listGatewayProviders(gateway.listProviders, httpsOrigin(community))
      .then(
        (policies) => ({ providers: providersForCreation(policies) }),
        (reason) => ({ error: gatewayMessage(reason) }),
      )
      .then((next) => {
        if (!live) return;
        // The form replaces the focused retry button, so keep focus in the pane.
        if (
          "providers" in next &&
          next.providers.length &&
          problem.current?.contains(document.activeElement)
        )
          pane.current?.focus();
        setResult(next);
        setPending(false);
      });
    return () => {
      live = false;
    };
  }, [gateway, community, pane, pending]);

  if (!result)
    return (
      <LoadingRegion pending label="Loading providers…">
        {null}
      </LoadingRegion>
    );
  if ("providers" in result && result.providers.length)
    return <Form {...props} providers={result.providers} />;
  return (
    <div role="alert" ref={problem}>
      <EmptyState
        icon={<WebhooksLogoIcon size={28} />}
        title={
          "error" in result
            ? "Couldn’t load providers"
            : "No compatible providers"
        }
        description={
          "error" in result
            ? result.error
            : "This version of Buzz can’t set up any of the providers on this gateway."
        }
        action={
          <Button
            variant="subtle"
            loading={pending}
            onClick={() => setPending(true)}
          >
            Retry loading providers
          </Button>
        }
      />
    </div>
  );
}

function Form({
  active,
  gateway,
  providers,
  host,
  keys,
  community,
  onRegistered,
  onSecretSaved,
  session,
  openDetail,
  requestDelete,
}: CreateProps & { providers: readonly CreationProvider[] }) {
  const relay = httpsOrigin(community);
  const first = providers[0];
  const preset = first?.preset;
  const [name, setName] = useState(first?.name ?? "");
  const [registered, setRegistered] = useState<Registered>();
  const [preview, setPreview] = useState(false);
  const agentName = name.trim();
  const [providerId, setProviderId] = useState(first?.id ?? "");
  const [mode, setMode] = useState<DeliveryMode>("channel_subscriptions");
  const [reusable, setReusable] = useState(false);
  const [shareError, setShareError] = useState("");
  const [behaviour, setBehaviour] = useState<UpdateBehaviour>(
    preset?.behaviour ?? "new_message",
  );
  const [expressions, setExpressions] = useState<Expressions>(
    preset ?? DEFAULT_EXPRESSIONS,
  );
  const [advanced, setAdvanced] = useState(!preset);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [secret, setSecret] = useState("");

  const progress = useRef<Progress>({});
  const authorize = host.prepareRemoteAgentAuthorization;
  const provider = providers.find((entry) => entry.id === providerId);
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const mounted = new AbortController();
    lifetime.current = mounted;
    return () => mounted.abort();
  }, []);

  function chooseProvider(next: WebhookProvider | undefined) {
    const defaults = next?.preset;
    setName((current) =>
      !current.trim() || current === provider?.name
        ? (next?.name ?? "")
        : current,
    );
    if (next?.id !== providerId) {
      setSecret("");
      setPreview(false);
    }
    setProviderId(next?.id ?? "");
    setExpressions(defaults ?? DEFAULT_EXPRESSIONS);
    setBehaviour(defaults?.behaviour ?? "new_message");
    setAdvanced(
      (open) =>
        open ||
        !defaults ||
        (mode === "caller_selects_channel" && !defaults.channel.trim()),
    );
  }

  const grouped = behaviour !== "new_message";
  const complete =
    !!provider &&
    !!agentName &&
    agentName.length <= 64 &&
    !!expressions.message.trim() &&
    (mode !== "caller_selects_channel" || !!expressions.channel.trim()) &&
    (!grouped || !!expressions.groupId.trim()) &&
    (!provider.secretRequired || !!secret.trim());

  async function add() {
    if (!authorize || !provider || !complete || busy || registered) return;
    setError("");
    setBusy(true);
    const pending = progress.current;
    const { signal } = lifetime.current;
    const live = () => signal.throwIfAborted();
    try {
      if (!pending.agent) {
        if (pending.registration?.name !== agentName)
          pending.registration = {
            name: agentName,
            key: crypto.randomUUID(),
          };
        const agent = await keys.register(
          agentName,
          community,
          pending.registration.key,
        );
        live();
        pending.agent = agent;
      }
      const agent = pending.agent;
      if (!pending.attested) {
        const authorization = await authorize(agent, signal);
        live();
        await keys.attest(agent, authorization, community);
        live();
        pending.attested = true;
        // Channel filters don't apply when the caller picks the channel, so
        // there's nothing for other channels to reuse. The integration works
        // without this, so a failure is reported instead of stopping setup.
        if (reusable && mode === "channel_subscriptions") {
          const { reason } = await saveAddPolicy(
            session,
            keys,
            agent,
            authorization,
            community,
            "anyone",
          );
          live();
          pending.shareError = reason;
        }
      }
      pending.sent ??= configureBody({
        agent,
        provider: provider.id,
        mode,
        behaviour,
        expressions,
        revision: 1,
        ...(provider.secretRequired && { secret: secret.trim() }),
      });
      const reply = await gateway.createIntegration(relay, pending.sent);
      const integrationId = reply.id;
      if (
        typeof integrationId !== "string" ||
        typeof reply.delivery_url !== "string"
      )
        throw new Error("The gateway returned no webhook URL.");
      setShareError(pending.shareError ?? "");
      progress.current = {};
      setSecret("");
      saveSetup(relay, session.viewer, integrationId, connectStep(provider));
      setRegistered({
        integrationId,
        agent,
        name: agentName,
        url: reply.delivery_url,
        revision: 1,
      });
      onRegistered(integrationId);
    } catch (reason) {
      if (signal.aborted) return;
      if (notApplied(reason)) pending.sent = undefined;
      setError(gatewayMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  const locked = busy || !!progress.current.sent;
  const bound = locked || !!progress.current.agent;
  const disabled = busy || !authorize || !complete;

  if (registered && provider)
    return active ? (
      <>
        <ErrorText>
          {shareError &&
            `The integration works, but listing it for reuse couldn’t be confirmed. ${shareError} Check the setting on the integration’s page.`}
        </ErrorText>
        <Setup
          registered={registered}
          provider={provider}
          session={session}
          gateway={gateway}
          relay={relay}
          copyText={host.writeClipboardText}
          mode={mode}
          expressions={expressions}
          initialStep={connectStep(provider)}
          onSaved={(saved) => onSecretSaved(registered.integrationId, saved)}
          onDone={() => openDetail(registered.integrationId)}
          requestDelete={requestDelete}
        />
      </>
    ) : null;
  return (
    <>
      <SetupProgress step={0} />
      <header className={styles.paneHeader}>
        <h3 className={styles.paneTitle}>Create integration</h3>
        <p className={styles.help}>
          You’ll need access to the service’s webhook settings.
        </p>
      </header>
      <div className={styles.pair}>
        <Select
          label="Provider"
          variant="field"
          value={providerId}
          disabled={bound}
          leading={<ProviderMark provider={providerId} compact />}
          groups={[
            {
              label: "",
              options: providers.map((entry) => ({
                value: entry.id,
                label: entry.name,
                leading: <ProviderMark provider={entry.id} compact />,
              })),
            },
          ]}
          onValueChange={(id) =>
            chooseProvider(providers.find((entry) => entry.id === id))
          }
        />
        <Field
          label="Name"
          description={
            providerId === "buildkite"
              ? "Include the organization, like Buildkite - Acme."
              : "Use a name channels will recognize."
          }
        >
          <Input
            value={name}
            disabled={bound}
            onValueChange={setName}
            maxLength={64}
          />
        </Field>
      </div>
      <Field label="Owner">
        <RadioGroup defaultValue="you" aria-label="Owner">
          <Radio
            value="you"
            label="You"
            description="You manage settings, secrets, and deletion."
          />
          <Radio
            value="group"
            disabled
            label="Group (coming soon)"
            description="Share ownership and management with a group."
          />
        </RadioGroup>
      </Field>
      {mode === "channel_subscriptions" && (
        <Checkbox
          label="List for reuse"
          description="Shows it to everyone who adds an integration to a channel. Unlisted ones are still available under Show all integrations."
          checked={reusable}
          disabled={bound}
          onCheckedChange={setReusable}
        />
      )}
      <details
        className={styles.section}
        open={advanced}
        onToggle={(event) => setAdvanced(event.currentTarget.open)}
      >
        <summary className={styles.sectionTitle}>Advanced</summary>
        <div className={styles.sectionBody}>
          <p className={styles.help}>
            {provider?.preset
              ? `Filled in from the ${provider.name} preset.`
              : `${provider?.name ?? "This provider"} has no preset. Write the message expression.`}
          </p>
          <Checkbox
            label="The webhook caller will indicate which channel to notify for every request"
            description={
              <>
                Buzz normally routes webhook events using channel filters. Check
                this if the caller sends{" "}
                {providerId === "internal" ? (
                  <>
                    a <code>channel_name</code> or <code>channel_id</code>
                  </>
                ) : (
                  "a Buzz channel ID"
                )}{" "}
                in every request. You can’t change routing after creation.
              </>
            }
            checked={mode === "caller_selects_channel"}
            disabled={bound}
            onCheckedChange={(checked) =>
              setMode(
                checked ? "caller_selects_channel" : "channel_subscriptions",
              )
            }
          />
          <ExpressionFields
            provider={providerId}
            mode={mode}
            behaviour={behaviour}
            expressions={expressions}
            disabled={locked}
            onChange={setExpressions}
            creation={{ advanced, setBehaviour }}
          />
        </div>
      </details>
      {provider && (
        <fieldset className={styles.section}>
          {provider.secretRequired ? (
            <Field
              label="Signing secret"
              description={`Choose a secret now and keep it for ${isVendor(provider) ? provider.name : "your sender"}. Buzz can’t show it again.`}
            >
              <Input
                type="password"
                autoComplete="off"
                value={secret}
                disabled={locked}
                onValueChange={setSecret}
              />
            </Field>
          ) : (
            <p className={styles.help}>
              {provider.id === "buildkite"
                ? "Connect one organization at a time. You’ll get a URL here, then save the token from Buildkite."
                : isVendor(provider)
                  ? `${provider.name} shows a signing secret after you add the webhook there. Save it here right after you create the webhook.`
                  : "After creation, save the secret your sender signs its requests with."}
            </p>
          )}
        </fieldset>
      )}
      {preview && !advanced && (
        <MessageDataPreview
          key={providerId}
          provider={providerId}
          expression={expressions.messageData}
          example
        />
      )}
      <div className={styles.buttons}>
        <Button
          variant="prominent"
          loading={busy}
          disabled={disabled}
          onClick={() => void add()}
        >
          {error ? "Retry" : "Create integration"}
        </Button>
        {!advanced && expressions.messageData.trim() && (
          <Button
            variant="subtle"
            disabled={busy}
            aria-expanded={preview}
            onClick={() => setPreview(!preview)}
          >
            {preview ? "Hide preview" : "Preview post"}
          </Button>
        )}
      </div>
      <ErrorText>{error}</ErrorText>
    </>
  );
}

function useSubscribedChannels(
  session: Session,
  agent: string,
  testEnded: boolean,
) {
  const [found, setFound] =
    useState<readonly Readonly<{ channel: string; filter: string }>[]>();
  const [error, setError] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh after deleting a test from this page.
  useEffect(() => {
    let live = true;
    session
      .readRemote([
        {
          kinds: [45010],
          artifact: "current",
          "#type": [SUBSCRIPTION_TYPE],
          "#p": [agent],
          limit: 500,
        },
      ])
      .then((events) => {
        if (!live) return;
        setError("");
        setFound(
          events.flatMap((event) => {
            const subscription = parseSubscription(event);
            const channel = event.tags.find((tag) => tag[0] === "h")?.[1];
            return subscription?.agent === agent && channel
              ? [{ channel, filter: subscription.filter }]
              : [];
          }),
        );
      })
      .catch((reason) => live && setError(message(reason)));
    return () => {
      live = false;
    };
  }, [session, agent, testEnded]);
  return { subscriptions: found, error };
}

function IntegrationDetail({
  session,
  identity,
  gateway,
  relay,
  integration,
  copyText,
  authorize,
  keys,
  requestDelete,
  onSaved,
  reload,
  ref,
}: {
  ref: Ref<HTMLElement>;
  session: Session;
  identity: ReturnType<typeof useIdentities>;
  gateway: Gateway;
  relay: string;
  integration: Readonly<{
    id: string;
    agent: string;
    name: string | undefined;
    owner?: string | undefined;
    url?: string | undefined;
    provider?: string | undefined;
    settings?: unknown;
  }>;
  copyText: Services["host"]["writeClipboardText"];
  authorize: Services["host"]["prepareRemoteAgentAuthorization"];
  keys: AgentKeys;
  requestDelete: ((target: DeleteTarget) => void) | undefined;
  onSaved: (settings: unknown) => void;
  reload: () => Promise<IntegrationSettings>;
}) {
  const provider = providerFor(integration.provider);
  const owned = !!requestDelete;
  const [resume, setResume] = useState<SetupStep | undefined>(() =>
    owned ? readSetup(relay, session.viewer, integration.id) : undefined,
  );
  const settings = integrationSettings(integration.settings);
  const callerSelects = settings?.mode === "caller_selects_channel";
  const test = useChannelTest(
    session,
    relay,
    owned && !callerSelects ? integration.agent : undefined,
    integration.id,
  );
  // Without settings the routing is unknown, so only show a test already begun.
  const channelTest = settings || test?.channel ? test : undefined;
  const { subscriptions, error } = useSubscribedChannels(
    session,
    integration.agent,
    channelTest?.phase === "ended",
  );
  const source = identity(integration.agent, integration.name, true);
  const channelName = useChannelNames(
    session.channels,
    (subscriptions ?? []).map(({ channel }) => channel),
  );
  const sorted = [...(subscriptions ?? [])].sort((a, b) =>
    channelName(a.channel).localeCompare(channelName(b.channel)),
  );
  const reviewDelete = () =>
    requestDelete?.({
      integrationId: integration.id,
      agent: integration.agent,
      name: source.name,
      channels: subscriptions?.length,
    });

  if (resume && requestDelete && provider && integration.url && settings) {
    return (
      <section aria-label="Integration setup" className={styles.form}>
        <Setup
          registered={{
            integrationId: integration.id,
            agent: integration.agent,
            name: source.name,
            url: integration.url,
            revision: settings.revision,
          }}
          provider={provider}
          session={session}
          gateway={gateway}
          relay={relay}
          copyText={copyText}
          mode={settings.mode}
          expressions={settings.expressions}
          initialStep={resume}
          onSaved={onSaved}
          onDone={() => setResume(undefined)}
          requestDelete={requestDelete}
        />
      </section>
    );
  }

  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label="Integration detail"
      className={styles.form}
    >
      <header className={styles.paneHeader}>
        <IntegrationRow
          heading
          source={source}
          name={integration.name}
          provider={integration.provider}
          viewer={session.viewer}
          owner={integration.owner}
          identity={identity}
          managed={owned}
        />
        {!owned && (
          <p className={styles.help}>
            Whoever manages this integration can view its webhook URL, edit its
            settings and delete it.
          </p>
        )}
      </header>
      {callerSelects && (
        <p className={styles.help}>
          The provider selects the destination. This integration ignores channel
          subscriptions.
        </p>
      )}
      {integration.url && (
        <section aria-label="Delivery" className={styles.section}>
          <h4 className={styles.sectionTitle}>Webhook URL</h4>
          <WebhookUrl url={integration.url} copyText={copyText} />
          {provider && (
            <details>
              <summary className={styles.sectionTitle}>
                Connect {isVendor(provider) ? provider.name : "your sender"}
              </summary>
              <div className={styles.sectionBody}>
                <ProviderGuide provider={provider} />
                <p className={styles.help}>
                  Use Reset secret to finish setup or replace your current
                  secret.
                </p>
              </div>
            </details>
          )}
        </section>
      )}
      {owned &&
        authorize &&
        settings?.mode === "channel_subscriptions" &&
        integration.owner === session.viewer && (
          <ReuseSwitch
            session={session}
            relay={relay}
            agent={integration.agent}
            authorize={authorize}
            keys={keys}
          />
        )}
      {channelTest && (
        <TestChannel
          session={session}
          agent={integration.agent}
          provider={integration.provider ?? ""}
          test={channelTest}
        />
      )}
      <div className={styles.management}>
        {owned && (
          <section aria-label="Expressions" className={styles.section}>
            {settings ? (
              <EditExpressions
                gateway={gateway}
                relay={relay}
                id={integration.id}
                provider={integration.provider ?? ""}
                settings={settings}
                onSaved={onSaved}
                reload={reload}
              />
            ) : (
              <p className={styles.help}>
                This gateway didn’t return the saved expressions.
              </p>
            )}
          </section>
        )}
        {owned && provider && (
          <section aria-label="Signing secret" className={styles.section}>
            <Secret
              gateway={gateway}
              relay={relay}
              provider={provider}
              integrationId={integration.id}
              initialRevision={settings?.revision}
              onSaved={onSaved}
              reset
            />
          </section>
        )}
      </div>
      {!callerSelects && (
        <section aria-label="Channels" className={styles.section}>
          <InlineHeader level={4} size="large" flush title="Channels" />
          {error ? (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          ) : !subscriptions ? (
            <p role="status" className={styles.help}>
              Loading channels…
            </p>
          ) : sorted.length ? (
            <ul className={styles.channels}>
              {sorted.map(({ channel, filter }) => (
                <li key={channel}>
                  {describeDelivery(filter, `#${channelName(channel)}`)}
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.help}>
              It isn't subscribed in any channel you can see.
            </p>
          )}
          <p className={styles.help}>
            Open Integrations in a channel to change the updates it receives.
          </p>
        </section>
      )}
      {owned &&
        !channelTest?.busy &&
        (!channelTest?.channel || channelTest.phase === "ended") && (
          <div className={styles.buttons}>
            <Button variant="destructive" onClick={reviewDelete}>
              Delete
            </Button>
          </div>
        )}
    </section>
  );
}

function Webhooks({
  gateway,
  host,
  keys,
  create,
  session,
  community,
}: Shared & { session: Session; community: string; create: CreateTrigger }) {
  useEffect(() => session.channels.ensureList(), [session]);
  const [revision, setRevision] = useState(0);
  const relay = httpsOrigin(community);
  const [entries, setEntries] = useState<GatewayIntegration[]>();
  const [sources, setSources] = useState<readonly Integration[]>();
  const [failure, setFailure] = useState<{
    revision: number;
    message: string;
  }>();
  const archives = session.archives;
  const archiveState = useSyncExternalStore(
    archives?.subscribe ?? unsubscribed,
    archives?.snapshot ?? noArchives,
  );
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    // Publish names and registrations together. Choosing the first row by
    // public key while names are in flight can open the wrong integration.
    const managed = listGatewayIntegrations(
      gateway.listIntegrations,
      relay,
      signal,
    ).then(
      (integrations) => {
        if (signal.aborted) return;
        rememberProviders(session, integrations);
        resumeChannelTests(session, relay, integrations, (id) =>
          saveSetup(relay, session.viewer, id, undefined),
        );
        return integrations;
      },
      (reason) => {
        throw new Error(gatewayMessage(reason));
      },
    );
    const archived = Promise.resolve(
      archives && (revision ? archives.refresh() : archives.ensure()),
    ).then(
      () => {
        if (archives?.snapshot().status === "error")
          throw new Error(ARCHIVE_ERROR);
      },
      () => {
        throw new Error(ARCHIVE_ERROR);
      },
    );
    const directory = latestIntegrationSources(session).then(async (found) => {
      signal.throwIfAborted();
      const agents = found.map((entry) => entry.agent);
      if (agents.length)
        await session.profiles.ensure(agents).catch(() => {
          throw new Error(OWNERS_ERROR);
        });
      return found;
    });
    Promise.all([directory, managed, archived]).then(
      ([found, integrations]) => {
        if (signal.aborted) return;
        setEntries(integrations);
        setSources(found);
      },
      async (reason) => {
        if (signal.aborted) return;
        setFailure({ revision, message: message(reason) });
        // Mine is usable even if the community directory is unavailable.
        const registrations = await managed.catch(() => undefined);
        if (registrations && !signal.aborted) setEntries(registrations);
      },
    );
    return () => request.abort();
  }, [gateway, session, archives, relay, revision]);
  const loadError = failure?.revision === revision ? failure.message : "";
  const loaded = sources !== undefined;
  const ownerOf = useOwners(
    session.profiles,
    (sources ?? []).map((entry) => entry.agent),
  );
  const namesByAgent = new Map(
    sources?.map((source) => [source.agent, source.name]),
  );
  const [selected, setSelected] = useState<string>();
  // Unset until creation starts, so viewing integrations loads no providers.
  const [draft, setDraft] = useState<number>();
  const createPane = useRef<HTMLElement>(null);
  const detailPane = useRef<HTMLElement>(null);
  const created = useRef<string | undefined>(undefined);
  const [deletion, requestDelete] = useState<DeleteTarget>();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const archiveSender = (agent: string) =>
    archives?.writable && session.profiles.owner?.(agent) === session.viewer;
  const mine = (entries ?? []).map(
    ({ id, source_agent: agent, provider, delivery_url: url, settings }) => ({
      id,
      agent,
      provider,
      url,
      settings,
      name: namesByAgent.get(agent),
      owner: ownerOf.get(agent),
    }),
  );
  const listed = new Set(mine.map((entry) => entry.agent));
  const archived = new Set(archiveState?.archived);
  const others = (sources ?? [])
    .map((source) => ({
      ...source,
      owner: ownerOf.get(source.agent),
      id: source.agent,
      url: undefined,
      provider: undefined,
      settings: undefined,
    }))
    .filter(
      (source) =>
        !listed.has(source.agent) &&
        !archived.has(source.agent) &&
        source.owner !== session.viewer,
    );
  const identity = useIdentities(session, [
    mine.length ? session.viewer : undefined,
    ...[...mine, ...others].flatMap((entry) => [entry.owner, entry.agent]),
  ]);
  // Only a source profile's name labels an integration, so registrations
  // without one stay apart by their source agent's key.
  const source = (entry: { agent: string; name: string | undefined }) =>
    identity(entry.agent, entry.name, true);
  const sorted = [...mine, ...others].sort((a, b) =>
    source(a).name.localeCompare(source(b).name),
  );
  const groups = {
    Mine: sorted.filter((entry) => listed.has(entry.agent)),
    Available: sorted.filter((entry) => !listed.has(entry.agent)),
  };
  const creating = selected === CREATE;
  // The integration opened by default stays open while it's listed, so a
  // rename that reorders the list doesn't swap the pane and drop its draft.
  const [opening, setOpening] = useState<string>();
  const open =
    selected !== undefined
      ? undefined
      : mine.some((entry) => entry.id === opening)
        ? opening
        : groups.Mine[0]?.id;
  if (open !== opening) setOpening(open);
  const chosen = selected ?? open;
  const current = sorted.find((entry) => entry.id === chosen);

  function updateSettings(id: string, saved: unknown) {
    const next = integrationSettings(saved);
    if (next)
      setEntries((previous) =>
        previous?.map((entry) =>
          entry.id === id &&
          (integrationSettings(entry.settings)?.revision ?? 0) <= next.revision
            ? { ...entry, settings: saved }
            : entry,
        ),
      );
  }

  async function reloadSettings(id: string) {
    const refreshed = await listGatewayIntegrations(
      gateway.listIntegrations,
      relay,
      new AbortController().signal,
    );
    const entry = refreshed.find((item) => item.id === id);
    const settings = integrationSettings(entry?.settings);
    if (!settings)
      throw new Error("The gateway couldn't load the current settings.");
    updateSettings(id, entry?.settings);
    return settings;
  }

  async function remove(id: string, agent: string) {
    if (archives && archiveSender(agent)) {
      await archives.refresh();
      if (archives.state(agent) !== "archived")
        await archives.request("archive", agent);
    }
    try {
      const result = await gateway.deleteIntegration(relay, id);
      if (result.deleted !== true)
        throw new Error("The gateway couldn't confirm deletion.");
    } catch (reason) {
      if (
        !(
          reason instanceof Error &&
          "status" in reason &&
          reason.status === 404 &&
          "code" in reason &&
          reason.code === "not_found"
        )
      )
        throw reason;
    }
    saveSetup(relay, session.viewer, id, undefined);
    setEntries((previous) => previous?.filter((entry) => entry.id !== id));
    if (created.current === id) {
      created.current = undefined;
      setDraft(undefined);
    }
    setSelected((previous) =>
      previous === id || previous === CREATE ? undefined : previous,
    );
    setRevision((count) => count + 1);
  }

  function cancelDelete() {
    requestDelete(undefined);
    setDeleteError("");
  }

  async function deleteIntegration() {
    if (!deletion || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await remove(deletion.integrationId, deletion.agent);
      cancelDelete();
    } catch (reason) {
      setDeleteError(gatewayMessage(reason));
    } finally {
      setDeleting(false);
    }
  }

  // The page action and the keyboard shortcut share one draft.
  const openCreate = useCallback(() => {
    const fresh = !!created.current;
    created.current = undefined;
    setDraft((count = 0) => (fresh ? count + 1 : count));
    setSelected(CREATE);
  }, []);
  useEffect(() => create.listen(openCreate), [create, openCreate]);
  // In a narrow window the pane opens below the list. Only a choice moves
  // focus there, never the integration opened by default.
  useEffect(() => {
    if (selected)
      (selected === CREATE ? createPane : detailPane).current?.focus();
  }, [selected]);

  return (
    <div className={styles.split}>
      <nav aria-label="Integrations" className={styles.list}>
        <div className={styles.newRow}>
          <Button
            variant="prominent"
            aria-label="New integration"
            aria-current={creating || undefined}
            onClick={openCreate}
          >
            <PlusIcon size={16} aria-hidden="true" />
            New integration
          </Button>
        </div>
        <h3 className="sr-only">
          {loaded
            ? `${sorted.length} ${sorted.length === 1 ? "integration" : "integrations"}`
            : "Integrations"}
        </h3>
        <div className={styles.groups}>
          {Object.entries(groups).map(
            ([title, items]) =>
              items.length > 0 && (
                <details key={title} open={title === "Mine"}>
                  <summary className={styles.listTitle}>
                    {title} ({items.length})
                  </summary>
                  <ul>
                    {items.map((integration) => (
                      <li key={integration.id}>
                        <button
                          type="button"
                          className={styles.row}
                          aria-current={current === integration || undefined}
                          onClick={() => {
                            setSelected(integration.id);
                            if (current === integration)
                              detailPane.current?.focus();
                          }}
                        >
                          <IntegrationRow
                            source={source(integration)}
                            name={integration.name}
                            provider={integration.provider}
                            viewer={session.viewer}
                            owner={integration.owner}
                            identity={identity}
                            managed={listed.has(integration.agent)}
                          />
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              ),
          )}
        </div>
        {!loaded && !loadError && (
          <p role="status" className={styles.empty}>
            Loading integrations…
          </p>
        )}
        {loaded && !sorted.length && (
          <p className={styles.empty}>
            There are no integrations in this community yet.
          </p>
        )}
        <ErrorText>{loadError}</ErrorText>
        {loadError && (
          <Button
            variant="subtle"
            onClick={() => setRevision((count) => count + 1)}
          >
            Retry loading integrations
          </Button>
        )}
      </nav>
      <section
        ref={createPane}
        tabIndex={-1}
        aria-label="Create integration"
        className={styles.form}
        hidden={!creating}
      >
        {draft !== undefined && (
          <CreateIntegration
            key={draft}
            pane={createPane}
            active={creating}
            session={session}
            openDetail={setSelected}
            requestDelete={requestDelete}
            gateway={gateway}
            host={host}
            keys={keys}
            community={community}
            onRegistered={(id) => {
              created.current = id;
              setRevision((count) => count + 1);
            }}
            onSecretSaved={updateSettings}
          />
        )}
      </section>
      {!current && !creating && loaded && (
        <EmptyState
          icon={<WebhooksLogoIcon size={28} />}
          title="Bring updates into a channel"
          description="To reuse an integration, open Integrations in the channel header. To connect a new service, choose New integration here."
        />
      )}
      {current && (
        <IntegrationDetail
          key={current.id}
          ref={detailPane}
          session={session}
          identity={identity}
          gateway={gateway}
          relay={relay}
          integration={current}
          onSaved={(saved) => updateSettings(current.id, saved)}
          reload={() => reloadSettings(current.id)}
          copyText={host.writeClipboardText}
          authorize={host.prepareRemoteAgentAuthorization}
          keys={keys}
          requestDelete={listed.has(current.agent) ? requestDelete : undefined}
        />
      )}
      {deletion && (
        <AlertDialog
          title={`Delete ${deletion.name}?`}
          description={`Disable the webhook at the service first. Its URL will stop accepting deliveries${deletion.channels ? `, and at least ${deletion.channels} ${deletion.channels === 1 ? "channel" : "channels"} will stop getting posts` : " for every channel"}.${archiveSender(deletion.agent) ? " Its sender will be archived." : ""} Existing messages will stay in Buzz.`}
          pending={deleting}
          onClose={cancelDelete}
          actions={
            <>
              <Button disabled={deleting} onClick={cancelDelete}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                loading={deleting}
                disabled={deleting}
                onClick={() => void deleteIntegration()}
              >
                Delete integration
              </Button>
            </>
          }
        >
          <ErrorText>{deleteError}</ErrorText>
        </AlertDialog>
      )}
    </div>
  );
}

function WebhookSettings({ relay, host, keys, create }: Services) {
  const connection = useRelayConnection(relay);
  const connected =
    connection.status === "ready" &&
    !connection.cached &&
    connection.origin &&
    connection.viewer
      ? { ...connection, origin: connection.origin }
      : undefined;
  const advertised = useGateway(host, connected?.origin);
  // The host builds this object on each read; one per host keeps the list
  // from reloading on every render.
  const gateway = useMemo(() => host.webhookGateway, [host]);
  return (
    <section aria-label="Integrations" className={styles.settings}>
      <Header
        title="Integrations"
        subtitle="Connect services here. Open Integrations in a channel to choose its updates."
      />
      {!connected ? (
        <p role="status" className={styles.help}>
          Connect to a community to manage its integrations.
        </p>
      ) : advertised === undefined ? (
        <p role="status" className={styles.help}>
          Checking for a webhook gateway…
        </p>
      ) : advertised && gateway ? (
        <Webhooks
          key={`${connected.scope}:${connected.generation}`}
          gateway={gateway}
          host={host}
          keys={keys}
          create={create}
          session={connected.session}
          community={connected.origin}
        />
      ) : (
        <p role="status" className={styles.help}>
          This community doesn't have a webhook gateway.
        </p>
      )}
    </section>
  );
}

export function webhookSettings(services: Services) {
  return function Page() {
    return <WebhookSettings {...services} />;
  };
}
