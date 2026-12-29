import { useEffect, useRef, useState, useSyncExternalStore } from "react";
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
}: Props & { channel: string; onEnd: () => void }) {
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
              ? "Finish a build in the test pipeline. A Buildkite ping won’t post."
              : provider === "pagerduty"
                ? "Trigger an incident on your test service."
                : provider === "github"
                  ? "Trigger a selected event in your test repository."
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

export function TestChannel({
  session,
  agent,
  provider,
  active,
}: Props & { active: boolean }) {
  const [name] = useState(
    () => `webhook-test-${crypto.randomUUID().slice(0, 8)}`,
  );
  const [channel, setChannel] = useState<string>();
  const [phase, setPhase] = useState<
    "setup" | "watching" | "closing" | "archiving" | "ended"
  >("setup");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const mounted = new AbortController();
    lifetime.current = mounted;
    return () => mounted.abort();
  }, []);

  function endTest() {
    setError("");
    setConfirming(true);
  }

  async function run(action: "subscribe" | "archive") {
    if (busy) return;
    const { signal } = lifetime.current;
    setBusy(true);
    setError("");
    try {
      if (action === "archive") {
        if (!channel) return;
        if (phase !== "archiving") {
          setPhase("closing");
          await removeMember(session.memberAdministration, channel, agent);
          signal.throwIfAborted();
          await removeSubscription(session, channel, agent);
          signal.throwIfAborted();
          setPhase("archiving");
        }
        if (
          !session.channels.list().channels.find((room) => room.id === channel)
            ?.archived
        )
          await session.channelLifecycle.run("archive", channel, signal);
        setPhase("ended");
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
      signal.throwIfAborted();
      setChannel(id);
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
      setPhase("watching");
    } catch (reason) {
      if (!signal.aborted)
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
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
              : "See the first post here. Buzz will create a private channel for you and the sender, subscribe it to all test events and archive it after a day of inactivity."}
          </p>
          <p className={styles.help}>
            Other eligible channels can still subscribe to this sender. Limit
            events at the provider.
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
      {active && phase === "watching" && !confirming && channel && (
        <TestDelivery
          session={session}
          channel={channel}
          agent={agent}
          provider={provider}
          onEnd={endTest}
        />
      )}
      {confirming && phase !== "ended" && (
        <>
          <p>
            Disable the webhook at the provider first. Buzz will remove the
            sender, unsubscribe this channel and archive it. Existing messages
            will stay.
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
              {error ? "Retry cleanup" : "Unsubscribe and archive"}
            </Button>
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
            To remove the test registration too, choose View webhook, then
            Delete.
          </p>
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
