import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type {
  ContributionReader,
  ConversationExtensions,
} from "../../features/conversation/contracts";
import type { ChatIcon } from "../../features/conversation/service";
import type { ConversationHostServices } from "../../features/conversation/ConversationHost";
import {
  conversationWindows,
  isListTarget,
} from "../../features/popout/conversation-windows";
import { PortalContainer } from "../../shared/design-system/ui/portal-container";
import { ListWindow } from "./ListWindow";
import { ConversationWorkspace } from "./PageTabs";

/** Renders each open conversation window from this page, so it shares the
 * main window's session and plugins. */
export function ConversationWindows({
  host,
  extensions,
  chatIcons,
}: {
  host: ConversationHostServices;
  extensions: ConversationExtensions;
  chatIcons?: ContributionReader<ChatIcon> | undefined;
}) {
  const open = useSyncExternalStore(
    conversationWindows.subscribe,
    conversationWindows.snapshot,
  );
  const relay = useSyncExternalStore(host.relay.subscribe, host.relay.snapshot);
  if (relay.status !== "ready" || !relay.scope) return null;
  return open.map((entry) =>
    createPortal(
      <PortalContainer.Provider value={entry.view.document.body}>
        {isListTarget(entry.target) ? (
          <ListWindow
            session={relay.session}
            scope={relay.scope ?? ""}
            host={host}
            extensions={extensions}
            chatIcons={chatIcons}
          />
        ) : (
          <ConversationWorkspace
            id={`window:${entry.key}`}
            session={relay.session}
            scope={relay.scope ?? ""}
            target={entry.target}
            label={entry.label}
            host={host}
            extensions={extensions}
          />
        )}
      </PortalContainer.Provider>,
      entry.root,
      entry.key,
    ),
  );
}
