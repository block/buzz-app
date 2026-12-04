import { useMemo, useSyncExternalStore } from "react";
import type { Navigation } from "../../features/navigation/controller";
import { hasUnread } from "../../features/relay/inbox";
import {
  useChannelRoster,
  useRelayConnection,
} from "../../features/relay/react";
import type { RelayData } from "../../features/relay/service";
import { AtIcon, ChatsCircleIcon } from "../../shared/design-system/icons";
import { CountBadge } from "../../shared/design-system/ui/CountBadge";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { inboxRouteTarget } from "./route";

export function InboxPriority({
  relay,
  navigator,
}: {
  relay: RelayData;
  navigator: Navigation;
}) {
  const connection = useRelayConnection(relay);
  const { channels, unread } = connection.session;
  const roster = useChannelRoster(channels);
  const inbox = useSyncExternalStore(unread.subscribeInbox, unread.inbox);
  const dmIds = useMemo(
    () =>
      new Set(
        roster.channels
          .filter((channel) => channel.channelType === "dm")
          .map((channel) => channel.id),
      ),
    [roster.channels],
  );
  let mentions = 0;
  let dms = 0;
  if (connection.status === "ready")
    for (const item of inbox.items) {
      if (item.mention && hasUnread(item.mention)) mentions++;
      if (dmIds.has(item.channelId) && hasUnread(item)) dms++;
    }
  const destinations = [
    {
      activity: "mentions",
      label: "Mentions",
      noun: "mention",
      count: mentions,
      Icon: AtIcon,
    },
    {
      activity: "dms",
      label: "DMs",
      noun: "DM",
      count: dms,
      Icon: ChatsCircleIcon,
    },
  ] as const;

  return (
    <nav aria-label="Priority activity" className="shell-pages">
      {destinations.map(({ activity, label, noun, count, Icon }) => (
        <NavigationItem
          key={activity}
          label={label}
          icon={
            <span className="shell-page-icon">
              <Icon size={16} strokeWidth={2.5} />
            </span>
          }
          trailing={
            count > 0 && (
              <span data-navigation-unread="true">
                <CountBadge
                  count={count}
                  label={`${count} unread ${noun}${count === 1 ? "" : "s"}`}
                  tone="prominent"
                />
              </span>
            )
          }
          onClick={() => {
            void navigator.open(
              inboxRouteTarget({
                activity,
                attention: "unread",
                sender: "everyone",
              }),
              { focus: "content" },
            );
          }}
        />
      ))}
    </nav>
  );
}
