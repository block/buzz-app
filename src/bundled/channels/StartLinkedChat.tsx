import { ChatCircleIcon } from "../../shared/design-system/icons";
import { useState } from "react";
import type { ChannelMessage } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import type { Navigation } from "../../features/navigation/controller";
import { messageCopyLink } from "../../features/messages/message-copy";
import { openLinkedChat } from "../../features/solo/linked-chat";
import { MenuItem, MenuIcon } from "../../shared/design-system/ui/Menu";
import { useToastNotification } from "../../shared/design-system/ui/Toast";

/** Any message or conversation can start one: the source link is ordinary
 * draft text, so nothing is written to the source and its type, membership,
 * archive state and write access don't matter. */
export function canStartLinkedChat(session: RelaySession) {
  return !!(session.viewer && session.channelWrites.available);
}

/** The message action's match: any message the relay has accepted. */
export function canStartLinkedChatFrom(
  message: ChannelMessage,
  session: RelaySession,
) {
  return (
    canStartLinkedChat(session) &&
    (!message.delivery || ["accepted", "seen"].includes(message.delivery))
  );
}

/** Existing menu tree owns anchoring/dismissal. Nothing is published until first send. */
export function StartLinkedChat({
  session,
  navigation,
  channelId,
  message,
}: {
  session: RelaySession;
  navigation: Navigation;
  channelId: string;
  message?: ChannelMessage;
}) {
  const [busy, setBusy] = useState(false);
  const notify = useToastNotification();
  async function start() {
    if (busy || !canStartLinkedChat(session)) return;
    setBusy(true);
    try {
      const link = message
        ? messageCopyLink(message, session.scope)
        : `buzz://channel/${encodeURIComponent(channelId)}`;
      if (!link || (message && message.channelId !== channelId))
        throw new Error("This source is unavailable. Reopen it and try again.");
      const opened = await openLinkedChat(session.scope, navigation, {
        channelId,
        link,
      });
      if (opened !== "opened") setBusy(false);
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), "error");
      setBusy(false);
    }
  }
  return (
    <MenuItem
      disabled={busy || !canStartLinkedChat(session)}
      onClick={() => void start()}
    >
      <MenuIcon>
        <ChatCircleIcon size={16} aria-hidden="true" />
      </MenuIcon>
      Start Solo chat
    </MenuItem>
  );
}
