import { Avatar } from "../../shared/design-system/ui/Avatar";
import { type Identity, ownerLabel } from "./integrations";
import styles from "./Webhooks.module.css";

/** An identity's avatar, squircle for an agent and round for a person, as
 * message rows draw them. Decorative: the name beside it is the label. */
export function IdentityAvatar({
  identity,
  size,
}: {
  identity: Identity;
  size: "tiny" | "compact" | "small";
}) {
  return (
    <Avatar
      src={identity.picture}
      alt=""
      fallback={identity.name}
      size={size}
      shape={identity.agent ? "squircle" : "circle"}
    />
  );
}

/** Keep the verified byline visible even in the narrow channel picker. */
export function OwnerName({
  viewer,
  owner,
  identity,
}: {
  viewer: string | undefined;
  owner: string | undefined;
  identity: (pubkey: string) => Identity;
}) {
  return (
    <span className={styles.identity}>
      {owner && <IdentityAvatar identity={identity(owner)} size="tiny" />}
      {ownerLabel(viewer, owner, identity)}
    </span>
  );
}
