import { CheckIcon, HashIcon } from "../../shared/design-system/icons";
import type { WebhookProvider } from "./providers";
import styles from "./Webhooks.module.css";

export function SetupProgress({ step }: { step: number }) {
  return (
    <ol className={styles.progress} aria-label="Integration setup">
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
          {step > index && <span className="sr-only"> complete</span>}
        </li>
      ))}
    </ol>
  );
}

export function ProviderGuide({ provider }: { provider: WebhookProvider }) {
  switch (provider.id) {
    case "buildkite":
      return (
        <ol className={styles.instructions}>
          <li>
            <a
              href="https://buildkite.com/organizations/-/services/webhook/new"
              target="_blank"
              rel="noopener noreferrer"
            >
              Add a webhook in Buildkite
            </a>
            . Confirm you are in the correct organization. Paste the URL above.
          </li>
          <li>
            Choose <strong>HMAC signature</strong> in X-Buildkite-Signature and
            select only <strong>build.finished</strong>.
          </li>
          <li>
            Limit delivery to pipelines that subscribing channels may see. Save
            the webhook, then copy its token below.
          </li>
        </ol>
      );
    case "pagerduty":
      return (
        <p className={styles.help}>
          In PagerDuty, add a v3 webhook subscription. Paste the URL, choose the
          services and incident events to share and save. Copy its signing
          secret below.
        </p>
      );
    case "github":
      return (
        <p className={styles.help}>
          In GitHub, open Settings → Webhooks → Add webhook. Paste the URL,
          choose application/json and enter the same secret you saved here.
          Select the events to share and add the webhook.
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

export function ChannelGuide({ name }: { name: string }) {
  return (
    <section className={styles.callout} aria-label="Channel Setup">
      <h4 className={styles.deliveryTitle}>
        <HashIcon size={17} aria-hidden="true" />
        Channel Setup
      </h4>
      <p className={styles.help}>
        You can now configure individual channels to receive {name} events from
        their channel headers.
      </p>
    </section>
  );
}
