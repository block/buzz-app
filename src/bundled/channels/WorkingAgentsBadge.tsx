import { useLingui } from "@lingui/react/macro";
import { TypingDots } from "../../shared/design-system/ui/TypingDots";
import type { Profile } from "../../features/relay/contracts";
import { publicKeyLabels } from "../../shared/identity/public-key";
import styles from "./Channels.module.css";

export function WorkingAgentsBadge({
  agents,
  profiles,
  channelName,
  waiting = false,
}: {
  agents: readonly string[];
  profiles: ReadonlyMap<string, Profile>;
  channelName: string;
  waiting?: boolean;
}) {
  const { t } = useLingui();
  if (!agents.length) return null;
  const labels = publicKeyLabels(agents);
  const name = (agent: string) =>
    profiles.get(agent)?.name ?? labels.get(agent) ?? t`Agent`;
  const names = agents.map(name).join(", ");
  const ariaLabel = waiting
    ? t`${names} waiting in ${channelName}`
    : t`${names} working in ${channelName}`;
  return (
    <span
      className={`${styles.thinkingBadge} buzz-arrive`}
      data-channel-working=""
      data-indicator-layer="working"
      role="img"
      aria-label={ariaLabel}
    >
      <TypingDots state={waiting ? "waiting" : "working"} />
    </span>
  );
}
