import { useSyncExternalStore } from "react";
import type {
  ChannelMessage,
  ChannelSummary,
} from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import {
  CheckCircleIcon,
  CircleNotchIcon,
  LockIcon,
} from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import type { GatewayIntegration } from "./gateway";
import { Card } from "./Cards";
import { ErrorText, message } from "./fields";
import { useAddPolicy } from "./integrations";
import { isIntegrationSource, messageCard } from "./message-data";
import {
  addMember,
  ensureSubscription,
  removeMember,
  removeSubscription,
  subscribed,
} from "./subscriptions";
import styles from "./Webhooks.module.css";

const DAY = 86400;

function canTestInPlace(session: RelaySession) {
  return (
    session.channelCreation?.available &&
    session.channelLifecycle?.available &&
    session.memberAdministration?.available &&
    session.outbox?.supports(45010)
  );
}

type TestState = {
  name: string;
  channel?: string;
  phase: "recovering" | "setup" | "watching" | "closing" | "deleting" | "ended";
  busy: boolean;
  error: string;
  post?: ChannelMessage;
  readFailed: boolean;
};
type SavedTest = Pick<TestState, "phase" | "name"> & { channel: string };
const FRESH: TestState = {
  name: "",
  phase: "setup",
  busy: false,
  error: "",
  readFailed: false,
};

// Only the channel ID returned by creation belongs to the test. Never
// identify a channel for cleanup by its name.
const tests = new WeakMap<
  RelaySession,
  Map<string, ReturnType<typeof createTest>>
>();

function testPrefix(relay: string, viewer: string | undefined) {
  return `buzz.webhooks.test:${JSON.stringify([relay, viewer])}:`;
}

function testKey(
  session: RelaySession,
  relay: string,
  id: string,
  agent: string,
) {
  return testPrefix(relay, session.viewer) + JSON.stringify([id, agent]);
}

export function savedTests(relay: string, viewer: string) {
  const prefix = testPrefix(relay, viewer);
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(prefix));
  } catch {
    return []; // No access to saved tests on this device.
  }
}

function readTest(key: string): SavedTest | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const { channel, name, phase }: Record<string, unknown> = JSON.parse(raw);
    if (
      typeof channel === "string" &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(channel) &&
      typeof name === "string" &&
      /^webhook-test-[a-f0-9]{8}$/.test(name) &&
      (phase === "setup" ||
        phase === "watching" ||
        phase === "closing" ||
        phase === "deleting")
    )
      return { channel, name, phase };
  } catch {
    // Invalid or inaccessible storage cannot identify a test channel.
  }
}

// A channel can be listed before its details arrive. Resolves once they're
// current, or with nothing once the channel is gone.
function currentChannel(
  { channels }: RelaySession,
  id: string,
  signal: AbortSignal,
) {
  return new Promise<ChannelSummary | undefined>((resolve, reject) => {
    function check() {
      if (signal.aborted) {
        stop();
        reject(signal.reason);
        return;
      }
      const list = channels.list();
      if (list.status !== "ready") return;
      const room = list.channels.find((item) => item.id === id);
      if (
        room?.cached ||
        room?.metadataCached ||
        room?.metadataPending ||
        // Only a complete roster read proves the channel is gone.
        (!room && (list.coverage === "partial" || !list.rosterAsOf))
      )
        return;
      stop();
      resolve(room);
    }
    const unsubscribe = channels.subscribeList(check, { traffic: false });
    function stop() {
      unsubscribe();
      signal.removeEventListener("abort", check);
    }
    signal.addEventListener("abort", check);
    check();
  });
}

function createTest(session: RelaySession, agent: string, key: string) {
  let state = FRESH;
  // Save the returned ID before adding the sender. Never store posts or credentials.
  function checkpoint() {
    const { channel, name, phase } = state;
    try {
      if (!channel || phase === "ended") localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify({ channel, name, phase }));
      return true;
    } catch {
      // Fail closed before subscription, but never block cleanup.
      return false;
    }
  }
  const listeners = new Set<() => void>();
  function update(change: Partial<TestState>) {
    state = { ...state, ...change };
    for (const notify of listeners) notify();
  }

  // Keep watching across navigation, but release the window as soon as
  // cleanup starts or the signed-in session ends.
  let stopWatching: (() => void) | undefined;
  function watch(channel: string, onVerified?: () => void) {
    const { channels, lifetimeSignal } = session;
    function check() {
      if (state.phase !== "watching" || state.busy || lifetimeSignal.aborted)
        return;
      const window = channels.window(channel);
      const readFailed = window.status === "error";
      if (state.readFailed !== readFailed) update({ readFailed });
      if (window.freshness === "cached") return;
      const post = window.rows.find(
        (row) =>
          row.channelId === channel &&
          (row.signerId ?? row.authorId) === agent &&
          !row.membership &&
          !row.delivery &&
          !row.forward,
      );
      if (!post) return;
      stopWatching?.();
      update({ post });
      void run("cleanup");
      onVerified?.();
    }
    channels.ensure(channel);
    const unsubscribe = channels.subscribeWindow(channel, check);
    function stop() {
      unsubscribe();
      lifetimeSignal.removeEventListener("abort", stop);
      stopWatching = undefined;
    }
    stopWatching = stop;
    lifetimeSignal.addEventListener("abort", stop, { once: true });
    check();
  }

  async function resume(saved: SavedTest, onVerified: () => void) {
    const { lifetimeSignal } = session;
    if (state.channel || state.busy || lifetimeSignal.aborted) return;
    update({ ...saved, phase: "recovering", busy: true });
    let room: ChannelSummary | undefined;
    try {
      room = await currentChannel(session, saved.channel, lifetimeSignal);
    } catch {
      return; // The session ended. The next one resumes the test.
    }
    if (!room || room.archived) {
      state = FRESH;
      checkpoint();
      update({ error: "The last test channel expired or was deleted." });
      return;
    }
    if (
      room.name !== saved.name ||
      room.visibility !== "private" ||
      room.viewerRole !== "owner" ||
      room.ttlSeconds !== DAY ||
      !room.members?.includes(session.viewer ?? "") ||
      room.members.some(
        (member) => member !== session.viewer && member !== agent,
      )
    ) {
      update({
        busy: false,
        phase: "ended",
        error:
          "Couldn’t confirm the original private test channel. Check it manually before starting another test.",
      });
      return;
    }
    update({ phase: saved.phase, busy: false });
    if (saved.phase === "watching") watch(saved.channel, onVerified);
    else void run("cleanup");
  }

  async function run(action: "subscribe" | "cleanup", onVerified?: () => void) {
    if (state.busy) return;
    if (state.phase === "ended") {
      // An unconfirmed channel keeps its record, so never start over it.
      if (action === "cleanup" || state.error) return;
      state = FRESH;
    }
    const { phase, channel } = state;
    const signal = session.lifetimeSignal;
    const name =
      state.name || `webhook-test-${crypto.randomUUID().slice(0, 8)}`;
    update({ busy: true, error: "", name });
    try {
      signal.throwIfAborted();
      if (action === "cleanup") {
        stopWatching?.();
        if (!channel) return;
        if (phase !== "deleting") {
          update({ phase: "closing" });
          checkpoint();
          await removeMember(session.memberAdministration, channel, agent);
          signal.throwIfAborted();
          await removeSubscription(session, channel, agent);
          signal.throwIfAborted();
          update({ phase: "deleting" });
          checkpoint();
        }
        await session.channelLifecycle.run("delete", channel, signal);
        update({ phase: "ended" });
        checkpoint();
        return;
      }
      // Retain the returned id even on partial failure. Never pick an existing
      // channel by its name, and never create another to retry membership.
      const id =
        channel ??
        (await session.channelCreation.create({
          name,
          visibility: "private",
          ttlSeconds: DAY,
        }));
      update({ channel: id });
      if (!checkpoint()) {
        throw new Error(
          "Couldn’t save the test channel on this device. No subscription was added.",
        );
      }
      signal.throwIfAborted();
      const room = await currentChannel(
        session,
        id,
        AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      ).catch(() => undefined);
      signal.throwIfAborted();
      if (
        room?.visibility !== "private" ||
        room.ttlSeconds !== DAY ||
        room.archived
      )
        throw new Error(
          "Couldn’t confirm a private channel with a one-day lifetime. Check its settings before continuing.",
        );
      await addMember(session.memberAdministration, id, agent);
      signal.throwIfAborted();
      if (!channel || !(await subscribed(session, id, agent))) {
        signal.throwIfAborted();
        await ensureSubscription(session, id, agent, "true", { adding: true });
      }
      signal.throwIfAborted();
      update({ phase: "watching" });
      checkpoint();
    } catch (reason) {
      update({ error: message(reason) });
    } finally {
      update({ busy: false });
      if (state.phase === "watching" && state.channel && !signal.aborted)
        watch(state.channel, onVerified);
    }
  }
  return {
    resume,
    run,
    snapshot: () => state,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
  };
}

const idle = () => undefined;
const noop = () => () => {};
function testStore(session: RelaySession, agent: string, key: string) {
  let active = tests.get(session);
  if (!active) {
    active = new Map();
    tests.set(session, active);
  }
  let store = active.get(key);
  if (!store) {
    store = createTest(session, agent, key);
    active.set(key, store);
  }
  return store;
}

// Restore every managed test, including ones outside the selected pane, and
// forget those whose integration is gone. `entries` must be the complete list.
export function resumeChannelTests(
  session: RelaySession,
  relay: string,
  entries: readonly GatewayIntegration[],
  verified: (id: string) => void,
) {
  if (!session.viewer || !canTestInPlace(session)) return;
  const orphans = new Set(savedTests(relay, session.viewer));
  for (const { id, source_agent: agent } of entries) {
    const key = testKey(session, relay, id, agent);
    orphans.delete(key);
    const saved = readTest(key);
    if (saved)
      void testStore(session, agent, key).resume(saved, () => verified(id));
  }
  // A test this session opened may be newer than the list.
  for (const key of orphans)
    if (!tests.get(session)?.has(key)) localStorage.removeItem(key);
}

/** The integration's test, or nothing when Buzz can't run one for it. Pass no
 * agent unless the viewer manages it and channels choose its events. */
export function useChannelTest(
  session: RelaySession,
  relay: string,
  agent: string | undefined,
  integrationId: string,
) {
  const policy = useAddPolicy(session, agent);
  const store =
    agent &&
    testStore(session, agent, testKey(session, relay, integrationId, agent));
  const state = useSyncExternalStore<TestState | undefined>(
    store ? store.subscribe : noop,
    store ? store.snapshot : idle,
  );
  if (
    store &&
    state &&
    (state.channel || (canTestInPlace(session) && policy !== "nobody"))
  )
    return { ...store, ...state };
}

function Waiting({
  session,
  channel,
  provider,
  readFailed,
}: {
  session: RelaySession;
  provider: string;
  channel: string;
  readFailed: boolean;
}) {
  return (
    <>
      <ErrorText>{readFailed && "Couldn’t check this channel"}</ErrorText>
      <div className="flex items-start gap-2">
        {!readFailed && (
          <span role="status" className="shrink-0">
            <CircleNotchIcon
              className="motion-safe:animate-spin"
              size={17}
              aria-hidden="true"
            />
            <span className="sr-only">Waiting for the first post</span>
          </span>
        )}
        <p className={styles.help}>
          {provider === "buildkite"
            ? "Finish a build in a connected pipeline."
            : provider === "pagerduty"
              ? "Trigger an incident on a connected service."
              : provider === "github"
                ? "Trigger a selected event in a connected repository."
                : "Send a signed event to the webhook URL."}{" "}
          Buzz will show the first post here, and then it will automatically
          unsubscribe and delete the test channel.
        </p>
      </div>
      {readFailed && session.channels.refresh && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => session.channels.refresh?.(channel)}
        >
          Check again
        </Button>
      )}
    </>
  );
}

export function TestChannel({
  session,
  agent,
  provider,
  test,
  onVerified,
}: {
  session: RelaySession;
  agent: string;
  provider: string;
  test: NonNullable<ReturnType<typeof useChannelTest>>;
  onVerified?: () => void;
}) {
  const { name, channel, phase, busy, error, run, post } = test;
  const trusted = useSyncExternalStore(session.profiles.subscribe, () =>
    isIntegrationSource(session.profiles, agent),
  );
  const card = post && trusted && messageCard(post);
  return (
    <section aria-label="Test channel" className={styles.delivery}>
      <h4 className={styles.deliveryTitle}>
        {post ? (
          <CheckCircleIcon size={17} aria-hidden="true" />
        ) : (
          <LockIcon size={17} aria-hidden="true" />
        )}
        {post ? "First post received" : channel ? `#${name}` : "Test delivery"}
      </h4>
      {post &&
        (card ? (
          <Card layout={card.layout} />
        ) : (
          <p className={styles.testPost}>{post.content}</p>
        ))}
      {phase === "setup" && (
        <>
          <p className={styles.help}>
            Buzz creates a private channel that receives all events from this
            integration. Keep Buzz open. When the first post arrives, Buzz shows
            it here, unsubscribes and deletes the channel.
          </p>
          <div className={styles.buttons}>
            <Button
              variant="prominent"
              loading={busy}
              disabled={busy}
              onClick={() => void run("subscribe", onVerified)}
            >
              {channel ? "Retry setup" : "Create test channel"}
            </Button>
          </div>
        </>
      )}
      {phase === "watching" && channel && (
        <Waiting
          session={session}
          channel={channel}
          provider={provider}
          readFailed={test.readFailed}
        />
      )}
      {channel && !busy && (phase === "watching" || phase === "setup") && (
        <div className={styles.buttons}>
          <Button
            size="sm"
            variant="subtle"
            onClick={() => void run("cleanup")}
          >
            End test and delete channel
          </Button>
        </div>
      )}
      {busy && (
        <p role="status" className={styles.help}>
          {phase === "recovering"
            ? "Checking the saved test channel…"
            : phase === "deleting"
              ? "Deleting the test channel…"
              : phase === "closing"
                ? "Removing the sender and subscription…"
                : channel
                  ? "Subscribing to all events…"
                  : "Creating a private test channel…"}
        </p>
      )}
      {phase === "ended" && !error && (
        <>
          <p role="status" className={styles.notice}>
            Buzz removed the subscription and deleted the test channel. The
            integration is still active.
          </p>
          <div className={styles.buttons}>
            <Button
              size="sm"
              variant="subtle"
              onClick={() => void run("subscribe", onVerified)}
            >
              Test again
            </Button>
          </div>
        </>
      )}
      <ErrorText>{error}</ErrorText>
      {error && (phase === "closing" || phase === "deleting") && (
        <div className={styles.buttons}>
          <Button variant="outline" onClick={() => void run("cleanup")}>
            Retry cleanup
          </Button>
        </div>
      )}
    </section>
  );
}
