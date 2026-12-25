import { useEffect, useSyncExternalStore } from "react";
import type { ConversationExtensions } from "../../features/conversation/contracts";
import type { ConversationHostServices } from "../../features/conversation/ConversationHost";
import {
  sideWindowMount,
  sideWindowPick,
} from "../../features/popout/side-window";
import { conversationWindows } from "../../features/popout/conversation-windows";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowsInIcon,
} from "../../shared/design-system/icons";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { useChannelList } from "../../features/relay/react";
import type { RelaySession } from "../../features/relay/session";
import { SidebarList } from "../../features/channel-navigation/SidebarList";
import { SoloDraft } from "../../features/solo/SoloDraft";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { ConversationWorkspace } from "./PageTabs";
import { useChannelLabels } from "./useChannelLabels";
import styles from "./ListWindow.module.css";

/** The side window: main's sidebar draws the moved cards into its list, and
 * the conversation picked from them opens beside it. */
export function ListWindow({
  session,
  scope,
  host,
  extensions,
}: {
  session: RelaySession;
  scope: string;
  host: ConversationHostServices;
  extensions: ConversationExtensions;
}) {
  const list = useChannelList(session.channels);
  const { channels } = useChannelLabels(
    list.channels,
    session.profiles,
    session.names,
  );
  const pick = useSyncExternalStore(
    sideWindowPick.subscribe,
    sideWindowPick.snapshot,
  );
  // Nothing opens until a row is picked, so opening the window marks nothing read.
  useEffect(
    () => () => {
      sideWindowMount.set(null);
      sideWindowPick.clear();
    },
    [],
  );
  const notify = useToastNotification();
  const entry = pick.history[pick.index];
  const draft = typeof entry === "object" ? entry.draft : undefined;
  const selected =
    typeof entry === "string"
      ? channels.find((channel) => channel.id === entry)
      : undefined;
  return (
    <div className={styles.layout}>
      <nav aria-label="Side window" className={styles.nav}>
        <div className={styles.toolbar}>
          <IconButton
            hint="familiar"
            variant="ghost"
            aria-label="Go back"
            title="Go back"
            disabled={pick.index <= 0}
            onClick={() => sideWindowPick.go(-1)}
            icon={<ArrowLeftIcon size={16} aria-hidden="true" />}
          />
          <IconButton
            hint="familiar"
            variant="ghost"
            aria-label="Go forward"
            title="Go forward"
            disabled={pick.index >= pick.history.length - 1}
            onClick={() => sideWindowPick.go(1)}
            icon={<ArrowRightIcon size={16} aria-hidden="true" />}
          />
          <IconButton
            hint="familiar"
            variant="ghost"
            aria-label="Pop back into main window"
            title="Pop back into main window"
            onClick={() => conversationWindows.close("side")}
            icon={<ArrowsInIcon size={16} aria-hidden="true" />}
          />
        </div>
        <SidebarList
          navigation={{ label: "Side window sections" }}
          contentRef={sideWindowMount.set}
        >
          {null}
        </SidebarList>
      </nav>
      <div className={styles.pane}>
        {!selected && !draft && (
          <p className={styles.empty}>Pick a conversation</p>
        )}
        {draft && (
          <SoloDraft
            key={`${pick.index}:${draft.project ?? ""}:${!!draft.starred}`}
            projectId={draft.project}
            starred={draft.starred}
            session={session}
            scope={scope}
            extensions={extensions}
            focusRequest={pick.index + 1}
            onStarted={(id) => sideWindowPick.replace(id)}
            onFailed={(id, message, retry) => {
              // The chat was never made: its draft takes its place.
              if (sideWindowPick.current() === id)
                sideWindowPick.replace({ draft });
              notify(
                message,
                "error",
                retry
                  ? {
                      label: "Retry restoring message",
                      onClick: () => void retry(),
                      timeout: Infinity,
                    }
                  : undefined,
              );
            }}
          />
        )}
        {selected && (
          <ConversationWorkspace
            key={selected.id}
            id={`side-window:${selected.id}`}
            session={session}
            scope={scope}
            target={{ channelId: selected.id }}
            label={selected.name}
            host={host}
            extensions={extensions}
            readableOnly
          />
        )}
      </div>
    </div>
  );
}
