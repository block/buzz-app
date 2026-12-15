import type { ReactNode } from "react";
import { buzzOpenUrl } from "../../features/navigation/buzz-links";
import { CopyIcon, LinkIcon } from "../../shared/design-system/icons";
import { MenuIcon, MenuItem } from "../../shared/design-system/ui/Menu";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { writeClipboardText } from "../../shared/clipboard";

/** Copies the community's HTTPS `/open/channel` link when its origin is known,
 * falling back to the `buzz://channel` form otherwise. */
function ChannelCopyLinkMenuItem({
  channelId,
  communityOrigin,
}: {
  channelId: string;
  communityOrigin?: string | undefined;
}) {
  const buzz = `buzz://channel/${encodeURIComponent(channelId)}`;
  return (
    <CopyMenuItem
      text={buzzOpenUrl(buzz, communityOrigin) ?? buzz}
      label="Copy link"
      icon={<LinkIcon size={14} />}
      success="Link copied."
      failure="Couldn’t copy the link."
    />
  );
}

export function ChannelCopyNameMenuItem({ name }: { name: string }) {
  return (
    <CopyMenuItem
      text={name}
      label="Copy name"
      icon={<CopyIcon size={14} />}
      success="Name copied."
      failure="Couldn’t copy the name."
    />
  );
}

function CopyMenuItem({
  text,
  label,
  icon,
  success,
  failure,
}: {
  text: string;
  label: string;
  icon: ReactNode;
  success: string;
  failure: string;
}) {
  const notify = useToastNotification();
  return (
    <MenuItem
      onClick={async () => {
        try {
          await writeClipboardText(text);
          notify(success, "success");
        } catch {
          notify(failure, "error");
        }
      }}
    >
      <MenuIcon>{icon}</MenuIcon>
      {label}
    </MenuItem>
  );
}

export function ChannelCopyMenuItems({
  channel,
  name = channel.name,
  communityOrigin,
}: {
  channel: { id: string; name: string };
  name?: string | undefined;
  communityOrigin?: string | undefined;
}) {
  return (
    <>
      <ChannelCopyLinkMenuItem
        channelId={channel.id}
        communityOrigin={communityOrigin}
      />
      <ChannelCopyNameMenuItem name={name} />
    </>
  );
}
