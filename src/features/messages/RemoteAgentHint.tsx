import { useSyncExternalStore } from "react";
import { remoteExecutionDetail } from "../agents/execution-location";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Tooltip } from "../../shared/design-system/ui/Tooltip";
import type { ComposerSession } from "./composer-session";
import type { RelaySession } from "../relay/session";
import { useProfileOwner } from "../profiles/useProfileOwner";
import { CloudIcon } from "../../shared/design-system/icons";
import iconStyles from "./RemoteAgentHint.module.css";
import styles from "./Messages.module.css";

const noSubscribe = () => () => {};

type RemoteAgentProps = {
  session?: Pick<ComposerSession, "viewer" | "agentChoices"> | undefined;
  viewer: string | undefined;
  pubkey: string;
};

/** Execution evidence in this inventory belongs to the session's owner. */
function useRemoteDetail({ session, viewer, pubkey }: RemoteAgentProps) {
  const choices =
    viewer && viewer === session?.viewer ? session?.agentChoices : undefined;
  return useSyncExternalStore(
    choices?.subscribe ?? noSubscribe,
    () => {
      const agent = choices
        ?.snapshot()
        .identities.find((choice) => choice.pubkey === pubkey);
      return remoteExecutionDetail(agent?.execution, agent?.runtime);
    },
    () => undefined,
  );
}

export function RemoteWorkIcon({
  active,
  ...props
}: RemoteAgentProps & { active: boolean }) {
  return useRemoteDetail(props) ? (
    <CloudIcon
      className={iconStyles.cloud}
      data-active={active || undefined}
      size={16}
      aria-hidden="true"
    />
  ) : null;
}

export function RemoteAgentHint(props: RemoteAgentProps) {
  const detail = useRemoteDetail(props);
  return detail ? (
    <Tooltip content={detail}>
      <span
        className={styles.authorOwner}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need access to the execution details in the tooltip.
        tabIndex={0}
      >
        <span aria-hidden="true">· </span>
        Remote
      </span>
    </Tooltip>
  ) : null;
}

type ProfileOwner = ReturnType<typeof useProfileOwner>;

/** An `<Owner>’s agent` badge for a verified owner whose name is known. */
export function AgentOwnerBadge({
  owner,
  resolveName,
}: {
  owner: ProfileOwner;
  resolveName: (pubkey: string, fallback: string) => string;
}) {
  if (!owner?.profile || owner.profile.nameIsFallback) return null;
  const label = `${resolveName(owner.id, owner.profile.name)}’s agent`;
  return (
    <Badge truncate title={label}>
      {label}
    </Badge>
  );
}

/** An `<Owner>’s agent` badge beside any agent with a verified owner. */
export function AgentOwnerHint({
  session,
  pubkey,
  resolveName,
}: {
  session: Pick<RelaySession, "profiles"> | undefined;
  pubkey: string;
  resolveName: (pubkey: string, fallback: string) => string;
}) {
  const owner = useProfileOwner(session, pubkey);
  return <AgentOwnerBadge owner={owner} resolveName={resolveName} />;
}
