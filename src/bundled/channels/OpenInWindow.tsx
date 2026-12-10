import { ArrowSquareOutIcon } from "../../shared/design-system/icons";
import { MenuIcon, MenuItem } from "../../shared/design-system/ui/Menu";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import type { ChannelMessage } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import { useSyncExternalStore } from "react";
import {
  conversationWindows,
  openConversationWindow,
  type WindowTarget,
} from "../../features/popout/conversation-windows";
import { sideWindowSections } from "../../features/popout/side-window";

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

/** Moves a sidebar section into the side window, opening it, or brings it back to main. */
export function SideWindowItem({
  scope,
  sectionKey,
  onDone,
}: {
  scope: string;
  sectionKey: string;
  onDone?: () => void;
}) {
  const toast = useToastNotification();
  const inSide = useSyncExternalStore(sideWindowSections.subscribe, () =>
    sideWindowSections.has(scope, sectionKey),
  );
  const open = useSyncExternalStore(
    conversationWindows.subscribe,
    () => !!conversationWindows.find("side"),
  );
  // Set aside while the window is closed: the item reopens it.
  const shown = inSide && open;
  return (
    <MenuItem
      onClick={(event) => {
        onDone?.();
        if (shown) {
          sideWindowSections.remove(scope, sectionKey);
          if (!sideWindowSections.snapshot(scope).length)
            conversationWindows.find("side")?.view.close();
          return;
        }
        sideWindowSections.add(scope, sectionKey);
        const from = event.currentTarget.ownerDocument.defaultView ?? window;
        if (!openConversationWindow({ side: true }, "Side window", from)) {
          if (!inSide) sideWindowSections.remove(scope, sectionKey);
          toast("Couldn't open a new window", "error");
        }
      }}
    >
      <MenuIcon>
        <ArrowSquareOutIcon size={16} aria-hidden="true" />
      </MenuIcon>
      {shown
        ? "Move back to main window"
        : inSide
          ? "Open side window"
          : "Show in side window"}
    </MenuItem>
  );
}
