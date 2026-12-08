import { ArrowSquareOutIcon } from "../../shared/design-system/icons";
import { MenuIcon, MenuItem } from "../../shared/design-system/ui/Menu";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import type { ChannelMessage } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import {
  openConversationWindow,
  type WindowTarget,
} from "../../features/popout/conversation-windows";

/** Windows open only on a gesture, so the item opens it in its own click. */
export function OpenInWindowItem({
  target,
  label,
  children = "Open in new window",
}: {
  target: WindowTarget;
  label: string;
  children?: string;
}) {
  const toast = useToastNotification();
  return (
    <MenuItem
      onClick={(event) => {
        const from = event.currentTarget.ownerDocument.defaultView ?? window;
        if (!openConversationWindow(target, label, from))
          toast("Couldn't open a new window", "error");
      }}
    >
      <MenuIcon>
        <ArrowSquareOutIcon size={16} aria-hidden="true" />
      </MenuIcon>
      {children}
    </MenuItem>
  );
}

/** A thread root with replies, or a reply: something with a thread to open. */
export const opensThreadWindow = (message: ChannelMessage) =>
  !!message.threadRootId || message.replyCount > 0;

export const threadWindowTarget = (message: ChannelMessage): WindowTarget => ({
  channelId: message.channelId,
  threadId: message.threadRootId ?? message.id,
});

export function threadWindowLabel(
  message: ChannelMessage,
  session: RelaySession,
) {
  const name = session.channels
    .list()
    .channels.find((channel) => channel.id === message.channelId)?.name;
  return name ? `Thread in #${name}` : "Thread";
}
