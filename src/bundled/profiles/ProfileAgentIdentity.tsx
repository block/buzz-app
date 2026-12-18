import type { PanelProps } from "../../features/panels/service";
import { profileTarget } from "../../features/profiles/target";
import { agentOwnerLabel } from "../../features/profiles/owner-label";
import type { RelaySession } from "../../features/relay/session";
import { Button } from "../../shared/design-system/ui/Button";
import styles from "./Profiles.module.css";
import { useProfileName } from "./useProfileName";

export function ProfileAgentIdentity({
  session,
  owner,
  viewer,
  context,
}: {
  session: RelaySession;
  owner: string;
  viewer: string | undefined;
  context: PanelProps["context"];
}) {
  return (
    <section aria-label="Agent identity" className={styles.agentIdentity}>
      <OwnerLink
        session={session}
        owner={owner}
        viewer={viewer}
        context={context}
      />
    </section>
  );
}

function OwnerLink({
  session,
  owner,
  viewer,
  context,
}: {
  session: RelaySession;
  owner: string;
  viewer: string | undefined;
  context: PanelProps["context"];
}) {
  const shown = useProfileName(session, owner);
  const name = agentOwnerLabel(owner, viewer, shown);
  const target = profileTarget(owner);
  return (
    <div>
      {target && context?.canOpen(target) ? (
        <Button
          size="compact"
          variant="ghost"
          aria-label={`Open owner profile: ${shown}${owner === viewer ? " (you)" : ""}`}
          onClick={() => (context.push ?? context.open)(target)}
        >
          {name}
        </Button>
      ) : (
        name
      )}
    </div>
  );
}
