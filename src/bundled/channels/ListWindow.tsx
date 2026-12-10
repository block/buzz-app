import { useMemo, useState, useSyncExternalStore } from "react";
import type { ConversationExtensions } from "../../features/conversation/contracts";
import type { ConversationHostServices } from "../../features/conversation/ConversationHost";
import { channelIcon } from "../../features/channels/channel-icon";
import { sideWindowSections } from "../../features/popout/side-window";
import { conversationWindows } from "../../features/popout/conversation-windows";
import { ArrowsInIcon } from "../../shared/design-system/icons";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import type { ChannelSummary } from "../../features/relay/contracts";
import { useChannelList } from "../../features/relay/react";
import type { RelaySession } from "../../features/relay/session";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { ConversationWorkspace } from "./PageTabs";
import { sidebarSections } from "./sidebar-sections";
import { UnreadBadge, useUnreadState } from "./UnreadBadge";
import { useChannelLabels } from "./useChannelLabels";
import { useNeedsYou } from "../../features/relay/useNeedsYou";
import styles from "./ListWindow.module.css";

type Section = ReturnType<typeof sidebarSections<ChannelSummary>>[number];

/** The chosen sections, as the main sidebar files, names, orders and sorts them. */
export function sideSections(
  sections: readonly Section[],
  chosen: readonly string[],
) {
  return sections.filter((section) => chosen.includes(section.key));
}

function Row({
  session,
  channel,
  selected,
  onSelect,
}: {
  session: RelaySession;
  channel: ChannelSummary;
  selected: boolean;
  onSelect: () => void;
}) {
  const dm = channel.channelType === "dm";
  const { ordinary, count, manual, muted } = useUnreadState(
    session,
    channel.id,
    dm,
  );
  const needs = useNeedsYou(session, channel.id);
  // Solo labels bold every unread message and anything waiting on you, as
  // Buzz's own Solo rows do; mute quiets everything but a manual mark.
  const bold =
    channel.channelType === "solo"
      ? manual || (!muted && ((count ?? 0) > 0 || needs.waiting))
      : ordinary;
  const Icon = channelIcon(channel);
  return (
    <NavigationItem
      data-list-window-row={channel.id}
      aria-current={selected ? "page" : undefined}
      selected={selected}
      icon={<Icon size={16} aria-hidden="true" />}
      label={
        <span className={bold ? styles.unread : undefined}>{channel.name}</span>
      }
      trailing={
        <UnreadBadge
          session={session}
          channelId={channel.id}
          dm={dm}
          labelUnread={channel.channelType === "solo" ? "all" : "ordinary"}
        />
      }
      onClick={onSelect}
    />
  );
}

/** The side window: the sidebar sections moved out of main, and the conversation picked from them. */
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
  const { channels: roster } = useChannelLabels(
    list.channels,
    session.profiles,
    session.names,
  );
  // As the main sidebar lists them: no huddles or channels still loading.
  const channels = useMemo(
    () =>
      roster.filter((channel) => !channel.huddle && !channel.metadataPending),
    [roster],
  );
  const preferences = useSyncExternalStore(
    session.sidebarPreferences.subscribe,
    session.sidebarPreferences.snapshot,
  );
  const chosen = useSyncExternalStore(sideWindowSections.subscribe, () =>
    sideWindowSections.snapshot(scope),
  );
  const sections = useMemo(
    () => sideSections(sidebarSections(channels, preferences.data), chosen),
    [channels, preferences, chosen],
  );
  const rows = sections.flatMap((section) => section.rows);
  const closeWindow = () => conversationWindows.close("side");
  const popBackIn = closeWindow;
  const moveBack = (key: string) => {
    sideWindowSections.remove(scope, key);
    if (!sideWindowSections.snapshot(scope).length) closeWindow();
  };
  const [picked, setPicked] = useState<string>();
  // Nothing opens until a row is picked, so opening the window marks nothing read.
  const selected = rows.find((row) => row.id === picked);
  return (
    <div className={styles.layout}>
      <nav aria-label="Side window" className={styles.nav}>
        <NavigationItem
          icon={<ArrowsInIcon size={16} aria-hidden="true" />}
          label="Pop back into main window"
          onClick={popBackIn}
        />
        {sections.map((section) => (
          <section key={section.key} data-side-section={section.key}>
            <div className={styles.heading}>
              <h2 className={styles.title}>{section.title}</h2>
              <IconButton
                size="compact"
                variant="bare"
                aria-label={`Move ${section.title} back to main window`}
                title="Move back to main window"
                icon={<ArrowsInIcon size={14} aria-hidden="true" />}
                onClick={() => moveBack(section.key)}
              />
            </div>
            {section.rows.map((channel) => (
              <Row
                key={channel.id}
                session={session}
                channel={channel}
                selected={channel.id === selected?.id}
                onSelect={() => setPicked(channel.id)}
              />
            ))}
          </section>
        ))}
      </nav>
      <div className={styles.pane}>
        {!selected && <p className={styles.empty}>Pick a conversation</p>}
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
          />
        )}
      </div>
    </div>
  );
}
