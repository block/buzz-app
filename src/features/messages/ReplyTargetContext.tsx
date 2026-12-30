import { useMemo } from "react";
import { avatarMedia } from "../../shared/avatar-source";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { Button } from "../../shared/design-system/ui/Button";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { XIcon } from "../../shared/design-system/icons";
import { formatPublicKey } from "../../shared/identity/public-key";
import { useChannelIdentityNames } from "../identity-names/react";
import { plainText } from "../markdown/plain-text";
import type { ChannelMessage } from "../relay/contracts";
import { diffPreview } from "../relay/membership";
import type { useRowProfiles } from "../relay/react";
import type { RelaySession } from "../relay/session";
import { workflowLabel } from "../relay/workflow-attribution";
import styles from "./Messages.module.css";

/** A reply box's banner for the message it answers; no `target` means that
 * message is gone. */
export function ReplyTargetContext({
  session,
  channelId,
  profiles,
  target,
  onCancel,
}: {
  session: RelaySession;
  channelId: string;
  profiles: ReturnType<typeof useRowProfiles>;
  target: ChannelMessage | undefined;
  onCancel(): void;
}) {
  const resolveName = useChannelIdentityNames(session, channelId);
  // The banner's one line about its target. `plainText` flattens CommonMark,
  // replaces control characters and cuts the result at 200 characters; GFM
  // that the row renders (strikethrough, tables, task-list boxes) still
  // reaches the banner as source. A diff's content is a raw patch, never
  // Markdown, so it gets the sidebar's summary instead. `diffPreview` prints
  // the diff's file and description tags as sent: no length bound and no
  // control-character cleanup.
  const text = useMemo(
    () =>
      target?.diff
        ? diffPreview(target.diff)
        : plainText(target?.content ?? ""),
    [target?.diff, target?.content],
  );
  if (!target)
    return (
      <div className={styles.replyContext}>
        <span>Reply target is no longer available.</span>
        <Button size="sm" onClick={onCancel}>
          Cancel reply target
        </Button>
      </div>
    );
  const id = target.workflowOwnerId ?? target.authorId;
  const resolved = resolveName(
    id,
    profiles.get(id)?.name ?? formatPublicKey(id) ?? "Unknown author",
  );
  const name = target.workflowOwnerId ? workflowLabel(resolved) : resolved;
  return (
    <div className={styles.replyContext}>
      <Avatar
        src={avatarMedia(profiles.get(target.authorId)?.picture, session.media)}
        alt=""
        fallback={name}
        size="default"
      />
      <div>
        <span>Replying to {name}</span>
        {text && <p>{text}</p>}
      </div>
      <IconButton
        size="sm"
        aria-label="Cancel reply target"
        onClick={onCancel}
        icon={<XIcon size={16} aria-hidden="true" />}
      />
    </div>
  );
}
