import { useMemo, useState } from "react";
import type { ConversationExtensions } from "../../features/conversation/contracts";
import type { ConversationHostServices } from "../../features/conversation/ConversationHost";
import { channelIcon } from "../../features/channels/channel-icon";
import type { ChannelSummary } from "../../features/relay/contracts";
import { useChannelList } from "../../features/relay/react";
import type { RelaySession } from "../../features/relay/session";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { ConversationWorkspace } from "./PageTabs";
import { compareRecent } from "./sidebar-sections";
import { UnreadBadge, useUnreadState } from "./UnreadBadge";

/** Which conversations a list window shows. */
export function listMembers(
  channels: readonly ChannelSummary[],
  list: "solo" | "rest",
) {
  return channels
    .filter((channel) => !channel.archived)
    .filter((channel) =>
      list === "solo"
        ? channel.channelType === "solo"
        : channel.channelType !== "solo",
    )
    .sort(compareRecent);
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
  const { ordinary, count, manual } = useUnreadState(session, channel.id, dm);
  // Solo labels bold every unread message, as Buzz's own Solo rows do.
  const bold =
    channel.channelType === "solo" ? manual || (count ?? 0) > 0 : ordinary;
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

/** A second window with its own sidebar: one list and the conversation picked from it. */
export function ListWindow({
  list,
  session,
  scope,
  host,
  extensions,
}: {
  list: "solo" | "rest";
  session: RelaySession;
  scope: string;
  host: ConversationHostServices;
  extensions: ConversationExtensions;
}) {
  const { channels } = useChannelList(session.channels);
  const rows = useMemo(() => listMembers(channels, list), [channels, list]);
  const [picked, setPicked] = useState<string>();
  const selected = rows.find((row) => row.id === picked) ?? rows[0];
  return (
    <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <nav
        aria-label={list === "solo" ? "Solo chats" : "Conversations"}
        style={{
          width: 260,
          flex: "none",
          overflowY: "auto",
          padding: "var(--space-2)",
          borderInlineEnd: "1px solid var(--border)",
          background: "var(--surface-sidebar, var(--surface-panel))",
        }}
      >
        <h2
          style={{
            margin: "var(--space-2) var(--space-2) var(--space-3)",
            fontSize: "var(--text-label-sm)",
            color: "var(--text-metadata)",
            fontWeight: "var(--type-weight-semibold)",
          }}
        >
          {list === "solo" ? "Solo chats" : "Workspaces and channels"}
        </h2>
        {rows.map((channel) => (
          <Row
            key={channel.id}
            session={session}
            channel={channel}
            selected={channel.id === selected?.id}
            onSelect={() => setPicked(channel.id)}
          />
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
        {selected && (
          <ConversationWorkspace
            key={selected.id}
            id={`list-window:${list}:${selected.id}`}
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
