import { useMemo, useState, useSyncExternalStore } from "react";
import type { ConversationExtensions } from "../../features/conversation/contracts";
import type { ConversationHostServices } from "../../features/conversation/ConversationHost";
import { channelIcon } from "../../features/channels/channel-icon";
import { sideWindowSections } from "../../features/popout/side-window";
import { conversationWindows } from "../../features/popout/conversation-windows";
import { ArrowsInIcon } from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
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
        <span
          style={{
            fontWeight: bold ? "var(--type-weight-semibold)" : undefined,
          }}
        >
          {channel.name}
        </span>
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
  const closeWindow = () => conversationWindows.find("side")?.view.close();
  const popBackIn = closeWindow;
  const moveBack = (key: string) => {
    sideWindowSections.remove(scope, key);
    if (!sideWindowSections.snapshot(scope).length) closeWindow();
  };
  const [picked, setPicked] = useState<string>();
  // Nothing opens until a row is picked, so opening the window marks nothing read.
  const selected = rows.find((row) => row.id === picked);
  return (
    <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <nav
        aria-label="Side window"
        style={{
          width: "min(280px, 40%)",
          flex: "none",
          overflowY: "auto",
          padding: "var(--space-2)",
          borderInlineEnd: "1px solid var(--border)",
          background: "var(--surface-sidebar, var(--surface-panel))",
        }}
      >
        <Button
          variant="ghost"
          size="sm"
          onClick={popBackIn}
          style={{ width: "100%", justifyContent: "flex-start" }}
        >
          <ArrowsInIcon size={14} aria-hidden="true" />
          Pop back into main window
        </Button>
        {sections.map((section) => (
          <section key={section.key} data-side-section={section.key}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                margin:
                  "var(--space-3) var(--space-1) var(--space-1) var(--space-2)",
              }}
            >
              <h2
                style={{
                  flex: 1,
                  margin: 0,
                  fontSize: "var(--text-label-sm)",
                  color: "var(--text-metadata)",
                  fontWeight: "var(--type-weight-semibold)",
                }}
              >
                {section.title}
              </h2>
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
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
          minWidth: 0,
          minHeight: 0,
        }}
      >
        {!selected && (
          <p
            style={{
              margin: "auto",
              color: "var(--text-metadata)",
              fontSize: "var(--text-label-sm)",
            }}
          >
            Pick a conversation
          </p>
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
          />
        )}
      </div>
    </div>
  );
}
