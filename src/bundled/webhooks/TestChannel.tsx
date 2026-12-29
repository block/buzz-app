import { useEffect, useState, useSyncExternalStore } from "react";
import { useChannelWindow } from "../../features/relay/react";
import type { RelaySession } from "../../features/relay/session";
import {
  CheckCircleIcon,
  ClockIcon,
  LockIcon,
} from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { Card } from "./Cards";
import { isIntegrationSource, messageCard } from "./message-data";
import {
  addMember,
  ensureSubscription,
  removeMember,
  removeSubscription,
  subscribed,
} from "./subscriptions";
import styles from "./Webhooks.module.css";

type Props = { session: RelaySession; agent: string; provider: string };
const DAY = 86400;

export function canTestInPlace(session: RelaySession) {
  return (
    session.channelCreation?.available &&
    session.channelLifecycle?.available &&
    session.memberAdministration?.available &&
    session.outbox?.supports(45010)
  );
}

// Watch the ordinary channel projection, including removals and access changes.
// Only a post signed by the test sender in this new channel proves delivery.
function TestDelivery({
  session,
  channel,
  agent,
  provider,
  onEnd,
  verified,
}: Props & { channel: string; onEnd: () => void; verified: () => void }) {
  const window = useChannelWindow(session.channels, channel);
  const trusted = useSyncExternalStore(session.profiles.subscribe, () =>
    isIntegrationSource(session.profiles, agent),
  );
  const post =
    window.freshness !== "cached" &&
    window.rows.find(
      (row) =>
        row.channelId === channel &&
        (row.signerId ?? row.authorId) === agent &&
        !row.membership &&
        !row.delivery &&
        !row.forward,
    );
  useEffect(() => {
    if (post) verified();
  }, [post, verified]);
  const card = post && trusted && messageCard(post);
  return (
    <>
      {post ? (
        <>
          <p className={styles.notice} role="status">
            <CheckCircleIcon size={18} aria-hidden="true" />
            Delivery received
          </p>
          {card ? (
            <Card layout={card.layout} />
          ) : (
            <p className={styles.testPost}>{post.content}</p>
          )}
        </>
      ) : (
        <>
          <p className={styles.deliveryTitle} role="status">
            <ClockIcon size={17} aria-hidden="true" />
            {window.status === "error"
              ? "Couldn’t check this channel"
              : "Waiting for the first post"}
          </p>
          <p className={styles.help}>
            {provider === "buildkite"
              ? "Finish a build in a connected pipeline. A Buildkite ping won’t post."
              : provider === "pagerduty"
                ? "Trigger an incident on a connected service."
                : provider === "github"
                  ? "Trigger a selected event in a connected repository."
                  : "Send a signed event to the webhook URL."}{" "}
            The message will appear here.
          </p>
        </>
      )}
      <div className={styles.buttons}>
        {!post && session.channels.refresh && (
          <Button
            size="sm"
            variant="outline"
            disabled={window.status === "loading" || window.refreshing}
            onClick={() => session.channels.refresh?.(channel)}
          >
            Check again
          </Button>
        )}
        <Button size="sm" variant="subtle" onClick={onEnd}>
          End test
        </Button>
      </div>
    </>
  );
}

type TestState = {
  name: string;
  channel?: string;
  phase: "setup" | "watching" | "closing" | "archiving" | "ended";
  busy: boolean;
  error: string;
  verified: boolean;
};

// A test belongs to this registration and signed-in session. Navigating away can
// stop watching messages, but must not interrupt a confirmed cleanup or
// lose its channel id. Never identify a test by a channel name.
const tests = new WeakMap<
  RelaySession,
  Map<string, ReturnType<typeof createTest>>
>();

function createTest(session: RelaySession, agent: string) {
  let state: TestState = {
    name: "",
    phase: "setup",
    busy: false,
    error: "",
    verified: false,
  };
  const listeners = new Set<() => void>();
  function update(change: Partial<TestState>) {
    state = { ...state, ...change };
    for (const notify of listeners) notify();
  }

  async function run(action: "subscribe" | "archive") {
    const { busy, phase, channel } = state;
    if (busy || phase === "ended") return;
    const signal = session.lifetimeSignal;
    const name =
      state.name || `webhook-test-${crypto.randomUUID().slice(0, 8)}`;
    update({ busy: true, error: "", name });
    try {
      signal.throwIfAborted();
      if (action === "archive") {
        if (!channel) return;
        if (phase !== "archiving") {
          update({ phase: "closing" });
          await removeMember(session.memberAdministration, channel, agent);
          signal.throwIfAborted();
          await removeSubscription(session, channel, agent);
          signal.throwIfAborted();
          update({ phase: "archiving" });
        }
        if (
          !session.channels.list().channels.find((room) => room.id === channel)
            ?.archived
        )
          await session.channelLifecycle.run("archive", channel, signal);
        update({ phase: "ended" });
        return true;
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
      signal.throwIfAborted();
      const room = session.channels
        .list()
        .channels.find((item) => item.id === id);
      if (
        room?.visibility !== "private" ||
        room.ttlSeconds !== DAY ||
        room.archived ||
        room.metadataPending ||
        room.metadataCached ||
        room.cached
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
      update({ phase: "watching" });
    } catch (reason) {
      update({
        error: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      update({ busy: false });
    }
  }
  return {
    run,
    markVerified: () => {
      if (!state.verified) update({ verified: true });
    },
    snapshot: () => state,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
  };
}

const idle = () => undefined;
const noop = () => () => {};
export function useChannelTest(
  session: RelaySession,
  agent: string | undefined,
  integrationId: string | undefined,
) {
  let active = tests.get(session);
  if (!active) {
    active = new Map();
    tests.set(session, active);
  }
  const key = agent && integrationId ? `${integrationId}/${agent}` : undefined;
  let store = key ? active.get(key) : undefined;
  if (key && agent && !store) {
    store = createTest(session, agent);
    active.set(key, store);
  }
  const state = useSyncExternalStore<TestState | undefined>(
    store?.subscribe ?? noop,
    store?.snapshot ?? idle,
  );
  return store && state ? { ...store, ...state } : undefined;
}

export function TestChannel({
  session,
  agent,
  provider,
  test,
  reviewDelete,
}: Props & {
  test: NonNullable<ReturnType<typeof useChannelTest>>;
  reviewDelete: () => void;
}) {
  const { name, channel, phase, busy, error, run } = test;
  const [confirming, setConfirming] = useState(false);
  const closing = phase === "closing" || phase === "archiving";
  function endTest() {
    setConfirming(true);
  }

  return (
    <section aria-label="Test channel" className={styles.delivery}>
      <h4 className={styles.deliveryTitle}>
        {(!channel || phase === "watching") && (
          <LockIcon size={17} aria-hidden="true" />
        )}
        {channel ? `#${name}` : "Private test channel"}
      </h4>
      {phase === "setup" && !confirming && (
        <>
          <p className={styles.help}>
            {channel
              ? "Finish subscribing this test channel to see the first post here."
              : "See the first post here. A private channel for you and the sender will receive all its events. It archives after a day of inactivity."}
          </p>
          <p className={styles.help}>
            Limit events at the service. Other eligible channels can still
            receive them.
          </p>
          <div className={styles.buttons}>
            <Button
              variant="prominent"
              loading={busy}
              disabled={busy}
              onClick={() => void run("subscribe")}
            >
              {error ? "Retry setup" : "Create test channel"}
            </Button>
            {channel && !busy && (
              <Button variant="subtle" onClick={endTest}>
                End test
              </Button>
            )}
          </div>
        </>
      )}
      {phase === "watching" && !confirming && channel && (
        <TestDelivery
          session={session}
          channel={channel}
          agent={agent}
          provider={provider}
          onEnd={endTest}
          verified={test.markVerified}
        />
      )}
      {(confirming || closing) && phase !== "ended" && (
        <>
          <p>
            Buzz will remove the sender from this test channel, unsubscribe it
            and archive it. Messages stay in the archive. The webhook stays
            active for other channels unless you delete it separately.
          </p>
          <div className={styles.buttons}>
            {(phase === "setup" || phase === "watching") && (
              <Button
                variant="subtle"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </Button>
            )}
            <Button
              variant="prominent"
              loading={busy}
              disabled={busy}
              onClick={() => void run("archive")}
            >
              {closing && error ? "Retry cleanup" : "Unsubscribe and archive"}
            </Button>
            {!closing && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  if (await run("archive")) reviewDelete();
                }}
              >
                Archive, then review deletion
              </Button>
            )}
          </div>
        </>
      )}
      {phase === "ended" && (
        <>
          <p role="status" className={styles.notice}>
            <CheckCircleIcon size={17} aria-hidden="true" />
            Test channel archived
          </p>
          <p className={styles.help}>
            The webhook is still active. If you’re finished with it, disable it
            at the service before deleting it here.
          </p>
          <div className={styles.buttons}>
            <Button variant="outline" size="sm" onClick={reviewDelete}>
              Delete webhook…
            </Button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </section>
  );
}
