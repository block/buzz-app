import { useMemo, useState, useSyncExternalStore } from "react";
import type { ConversationExtensions } from "../../features/conversation/contracts";
import type { ConversationHostServices } from "../../features/conversation/ConversationHost";
import { sideWindowSections } from "../../features/popout/side-window";
import { conversationWindows } from "../../features/popout/conversation-windows";
import { ArrowsInIcon } from "../../shared/design-system/icons";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import type { ChannelSummary } from "../../features/relay/contracts";
import { useChannelList } from "../../features/relay/react";
import type { RelaySession } from "../../features/relay/session";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { SidebarList } from "../../features/channel-navigation/SidebarList";
import type { ContributionReader } from "../../features/conversation/contracts";
import type { ChatIcon } from "../../features/conversation/service";
import { ChannelSidebarItem } from "./ChannelSidebarItem";
import { SidebarSection } from "./SidebarSection";

const noSubscription = () => () => {};
import { ConversationWorkspace } from "./PageTabs";
import { sidebarSections } from "./sidebar-sections";
import { useChannelLabels } from "./useChannelLabels";
import styles from "./ListWindow.module.css";

type Section = ReturnType<typeof sidebarSections<ChannelSummary>>[number];

/** The chosen sections, as the main sidebar files, names, orders and sorts them. */
export function sideSections(
  sections: readonly Section[],
  chosen: readonly string[],
) {
  return sections.filter((section) => chosen.includes(section.key));
}

/** The side window: the sidebar sections moved out of main, and the conversation picked from them. */
export function ListWindow({
  session,
  scope,
  host,
  extensions,
  chatIcons,
}: {
  session: RelaySession;
  scope: string;
  host: ConversationHostServices;
  extensions: ConversationExtensions;
  chatIcons?: ContributionReader<ChatIcon> | undefined;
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
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggle = (key: string, open: boolean) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (open) next.delete(key);
      else next.add(key);
      return next;
    });
  const workingIds = useSyncExternalStore(
    session.agentActivity.subscribeWorking,
    session.agentActivity.workingSnapshot,
  );
  const working = useMemo(
    () => new Set<string>(JSON.parse(workingIds)),
    [workingIds],
  );
  const chatIcon = useSyncExternalStore(
    chatIcons?.subscribe ?? noSubscription,
    () => chatIcons?.snapshot()[0]?.component,
  );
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
        <SidebarList navigation={{ label: "Side window sections" }}>
          {sections.map((section) => (
            <SidebarSection
              key={section.key}
              sectionKey={section.key}
              title={section.title}
              icon={section.icon}
              session={session}
              open={!collapsed.has(section.key)}
              onToggle={(open) => toggle(section.key, open)}
              hideMoreActions
              headerActions={
                <IconButton
                  size="compact"
                  aria-label={`Move ${section.title} back to main window`}
                  title="Move back to main window"
                  icon={<ArrowsInIcon size={14} aria-hidden="true" />}
                  onClick={() => moveBack(section.key)}
                />
              }
            >
              {section.rows.map((channel) => (
                <ChannelSidebarItem
                  key={channel.id}
                  channel={channel}
                  session={session}
                  sectionKey={section.key}
                  chatIcon={
                    channel.channelType === "solo" ? chatIcon : undefined
                  }
                  working={working.has(channel.id)}
                  selected={selected?.id}
                  onSelect={setPicked}
                  onOpenThread={setPicked}
                  onOpenMessage={setPicked}
                />
              ))}
            </SidebarSection>
          ))}
        </SidebarList>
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
