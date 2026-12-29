import {
  GithubLogoIcon,
  WebhooksLogoIcon,
} from "../../shared/design-system/icons";
import { abbreviatedPublicKey } from "../../shared/identity/public-key";
import { IdentityAvatar } from "./IdentityName";
import { type Identity, TEST_PREFIX } from "./integrations";
import buildkite from "./vendor/buildkite.svg";
import datadogDark from "./vendor/datadog-white.svg";
import datadog from "./vendor/datadog-purple.svg";
import pagerduty from "./vendor/pagerduty.svg";
import styles from "./Webhooks.module.css";

// Public source profiles do not advertise the provider. A leading brand in
// the sender's published name is decoration only, never a routing decision.
function markFor(name: string | undefined) {
  const label = name?.startsWith(TEST_PREFIX)
    ? name.slice(TEST_PREFIX.length)
    : name;
  return /^(buildkite|github|pagerduty|datadog)\b/i
    .exec(label ?? "")?.[1]
    ?.toLowerCase();
}

export function ProviderMark({
  provider,
  source,
  compact = false,
}: {
  provider: string | undefined;
  source?: Identity;
  compact?: boolean;
}) {
  const size = compact ? 16 : 24;
  return (
    <span
      className={styles.brand}
      data-brand={provider}
      data-compact={compact || undefined}
      aria-hidden="true"
    >
      {provider === "buildkite" ? (
        <img src={buildkite} alt="" />
      ) : provider === "pagerduty" ? (
        <img src={pagerduty} alt="" />
      ) : provider === "github" ? (
        <GithubLogoIcon size={size} />
      ) : provider === "datadog" ? (
        <>
          <img
            src={datadog}
            data-icon-mode="light"
            alt=""
            className={styles.icon}
          />
          <img
            src={datadogDark}
            data-icon-mode="dark"
            alt=""
            className={styles.icon}
          />
        </>
      ) : source ? (
        <IdentityAvatar
          identity={source}
          size={compact ? "compact" : "small"}
        />
      ) : (
        <WebhooksLogoIcon size={size} />
      )}
    </span>
  );
}

export function IntegrationRow({
  source,
  name,
  provider,
  viewer,
  owner,
  identity,
  managed = false,
  compact = false,
  heading = false,
  showKey = false,
  summary,
}: {
  source: Identity;
  name: string | undefined;
  provider?: string | undefined;
  viewer: string | undefined;
  owner: string | undefined;
  identity: (pubkey: string) => Identity;
  managed?: boolean;
  compact?: boolean;
  heading?: boolean;
  showKey?: boolean;
  summary?: string;
}) {
  // The registration manager and the verified owner of a shared sender can differ.
  const contact = owner ?? (managed ? viewer : undefined);
  const person = contact ? identity(contact) : undefined;
  const key = abbreviatedPublicKey(source.pubkey);
  const Container = heading ? "div" : "span";
  return (
    <Container
      className={styles.integration}
      data-compact={compact || undefined}
      title={key}
    >
      <ProviderMark
        provider={provider ?? markFor(name)}
        source={source}
        compact={compact}
      />
      <Container className={styles.integrationText}>
        {heading ? (
          <h3 className={styles.paneTitle}>{source.name}</h3>
        ) : (
          <span className={styles.integrationName}>{source.name}</span>
        )}
        <span className={styles.integrationMeta}>
          {person && <IdentityAvatar identity={person} size="tiny" />}
          <span className={styles.byline}>
            {managed && (!owner || owner === viewer) ? (
              "Managed by you"
            ) : !person ? (
              "Unknown owner"
            ) : owner === viewer ? (
              "Yours"
            ) : (
              <>
                <span className="sr-only">Owner </span>
                {person.name}
                {managed && " · Managed by you"}
              </>
            )}
          </span>
          {summary && <span className={styles.summary}> · {summary}</span>}
          {(showKey || heading) && key && source.name !== key && (
            <span className={styles.sourceKey}>{key}</span>
          )}
        </span>
      </Container>
    </Container>
  );
}
