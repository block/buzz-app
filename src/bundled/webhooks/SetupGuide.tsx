import { CopyLabel, useCopyFeedback } from "../../shared/CopyFeedback";
import {
  CheckIcon,
  HashIcon,
  ShieldIcon,
} from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { abbreviatedPublicKey } from "../../shared/identity/public-key";
import type { RelaySession } from "../../features/relay/session";
import { useAddPolicy } from "./integrations";
import type { WebhookProvider } from "./providers";
import styles from "./Webhooks.module.css";

export function SetupProgress({ step }: { step: number }) {
  return (
    <ol className={styles.progress} aria-label="Webhook setup">
      {["Set up", "Connect", "Verify"].map((title, index) => (
        <li
          key={title}
          aria-current={step === index ? "step" : undefined}
          data-done={step > index || undefined}
        >
          <span aria-hidden="true">
            {step > index ? <CheckIcon size={14} /> : index + 1}
          </span>
          {title}
        </li>
      ))}
    </ol>
  );
}

export function ProviderGuide({
  provider,
  test,
}: {
  provider: WebhookProvider;
  test: boolean;
}) {
  switch (provider.id) {
    case "buildkite":
      return (
        <ol className={styles.instructions}>
          <li>
            In your Buildkite organization, open{" "}
            <strong>Settings → Notification Services</strong> and add a webhook.
            Paste the URL above.
          </li>
          <li>
            Choose <strong>HMAC signature</strong> in X-Buildkite-Signature and
            select only <strong>build.finished</strong>.
          </li>
          <li>
            {test
              ? "Choose Only Some Pipelines and select one test pipeline."
              : "Limit delivery to pipelines that subscribing channels may see."}{" "}
            Save the webhook, then copy its token below.
          </li>
        </ol>
      );
    case "pagerduty":
      return (
        <p className={styles.help}>
          In PagerDuty, add a v3 webhook subscription. Paste the URL, choose{" "}
          {test
            ? "one test service"
            : "the services and incident events to share"}{" "}
          and save. Copy its signing secret below.
        </p>
      );
    case "github":
      return (
        <p className={styles.help}>
          In GitHub, open Settings → Webhooks → Add webhook. Paste the URL,
          choose application/json and enter the same secret you saved here.
          Select {test ? "one test event" : "the events to share"} and add the
          webhook.
        </p>
      );
    default:
      return (
        <p className={styles.help}>
          Send signed JSON requests to this URL. Save the same signing secret in
          your sender and here.
        </p>
      );
  }
}

function instructions(name: string, agent: string, provider: string) {
  const filter =
    provider === "buildkite"
      ? "Choose Buildkite builds and paste your pipeline URL. The default is failed builds."
      : provider === "pagerduty"
        ? "Choose PagerDuty incidents and enter your service."
        : provider === "github"
          ? "Choose GitHub events and enter the repository as owner/name."
          : "Choose which updates to receive.";
  return `In the Buzz channel you manage, open Webhooks → Add subscription. Choose “${name}” (${abbreviatedPublicKey(agent)}). ${filter} Review the filter and select Subscribe.`;
}

export function channelAccess(policy: ReturnType<typeof useAddPolicy>) {
  switch (policy) {
    case "nobody":
      return "This agent has disabled invitations. Use a channel it already belongs to.";
    case "owner_only":
      return "This agent restricts invitations. Check with its owner or a Buzz admin before adding it to a channel.";
    case "anyone":
      return "Channel managers in this community can add this agent and subscribe to any events you send.";
    default:
      return "Channel managers can subscribe where the sender allows invitations. Only send events any of those channels may see.";
  }
}

export function ChannelGuide({
  session,
  agent,
  name,
  provider,
  test,
  copyText,
  verify = false,
}: {
  session: RelaySession;
  agent: string;
  name: string;
  provider: string;
  test: boolean;
  copyText: ((text: string) => Promise<void>) | undefined;
  verify?: boolean;
}) {
  const policy = useAddPolicy(session, agent);
  const { copied, failed, copy, status, pending } = useCopyFeedback({
    reportsRefusal: true,
  });
  const limited = policy === "nobody" || policy === "owner_only";
  return (
    <section className={styles.callout} aria-label="Channel setup">
      <div className={styles.deliveryTitle}>
        {limited ? (
          <ShieldIcon size={17} aria-hidden="true" />
        ) : (
          <HashIcon size={17} aria-hidden="true" />
        )}
        {test ? "Live test" : "Channel access"}
      </div>
      <p className={styles.help}>
        {channelAccess(policy)}
        {test && " The test label doesn’t restrict access."}
      </p>
      {verify && (
        <p>
          Open <strong>Webhooks</strong> in{" "}
          {test ? "a private test channel" : "a channel you manage"}.{" "}
          {test && "Show tests. "}Choose <strong>{name}</strong>, set a filter
          and subscribe.{" "}
          {provider === "buildkite"
            ? "Finish a matching build and look for its message. A ping won’t post."
            : "Trigger a matching event and look for its message."}
        </p>
      )}
      {test ? (
        <p className={styles.help}>
          After testing, disable the webhook at the source, unsubscribe the
          channel and delete this webhook.
        </p>
      ) : (
        policy &&
        !limited &&
        copyText && (
          <div className={styles.buttons}>
            <Button
              aria-label="Copy channel instructions"
              disabled={pending}
              focusableWhenDisabled
              variant="outline"
              size="sm"
              onClick={() =>
                void copy(() => copyText(instructions(name, agent, provider)))
              }
            >
              <CopyLabel
                label="Copy channel instructions"
                copied={copied}
                failed={failed}
              />
            </Button>
            {status}
          </div>
        )
      )}
    </section>
  );
}
