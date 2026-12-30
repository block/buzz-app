import {
  GithubLogoIcon,
  WebhooksLogoIcon,
} from "../../shared/design-system/icons";
import { abbreviatedPublicKey } from "../../shared/identity/public-key";
import { IdentityAvatar } from "./IdentityName";
import { type Identity, ownerLabel, providerHint } from "./integrations";
import buildkite from "./vendor/buildkite.svg";
import datadogDark from "./vendor/datadog-white.svg";
import datadog from "./vendor/datadog-purple.svg";
import pagerduty from "./vendor/pagerduty.svg";
import styles from "./Webhooks.module.css";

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
}) {
  // The registration manager and the verified owner of a shared sender can differ.
  const person = owner ? identity(owner) : undefined;
  const showOwner = !managed || (owner !== viewer && (heading || !!owner));
  const key = abbreviatedPublicKey(source.pubkey);
  const Container = heading ? "div" : "span";
  return (
    <Container
      className={styles.integration}
      data-compact={compact || undefined}
      title={heading ? undefined : key}
    >
      <ProviderMark
        provider={provider ?? providerHint(name)}
        source={source}
        compact={compact}
      />
      <Container className={styles.integrationText}>
        {heading ? (
          <h3 className={styles.paneTitle}>{source.name}</h3>
        ) : (
          <span className={styles.integrationName}>{source.name}</span>
        )}
        {!compact && (
          <span className={styles.integrationMeta}>
            {person && <IdentityAvatar identity={person} size="tiny" />}
            <span className={styles.byline}>
              {showOwner && ownerLabel(viewer, owner, identity)}
              {managed && (showOwner ? " · Managed by you" : "Managed by you")}
            </span>
            {showKey && key && source.name !== key && (
              <span className={styles.sourceKey}>{key}</span>
            )}
          </span>
        )}
      </Container>
    </Container>
  );
}
