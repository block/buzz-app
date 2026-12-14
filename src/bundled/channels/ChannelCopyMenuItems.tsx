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
  const notify = useToastNotification();
  const buzz = `buzz://channel/${encodeURIComponent(channelId)}`;
  const link = buzzOpenUrl(buzz, communityOrigin) ?? buzz;
  return (
    <MenuItem
      onClick={() =>
        writeClipboardText(link).then(
          () => notify("Link copied.", "success"),
          () => notify("Couldn’t copy the link.", "error"),
        )
      }
    >
      <MenuIcon>
        <LinkIcon size={14} />
      </MenuIcon>
      Copy link
    </MenuItem>
  );
}

export function ChannelCopyNameMenuItem({ name }: { name: string }) {
  const notify = useToastNotification();
  return (
    <MenuItem
      onClick={async () => {
        try {
          await writeClipboardText(name);
          notify("Name copied.", "success");
        } catch {
          notify("Couldn’t copy the name.", "error");
        }
      }}
    >
      <MenuIcon>
        <CopyIcon size={14} />
      </MenuIcon>
      Copy name
    </MenuItem>
  );
}

export function ChannelCopyMenuItems({
  channel,
  communityOrigin,
}: {
  channel: { id: string; name: string };
  communityOrigin?: string | undefined;
}) {
  return (
    <>
      <ChannelCopyLinkMenuItem
        channelId={channel.id}
        communityOrigin={communityOrigin}
      />
      <ChannelCopyNameMenuItem name={channel.name} />
    </>
  );
}
