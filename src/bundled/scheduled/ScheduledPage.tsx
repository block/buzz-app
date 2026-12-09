import { useEffect, useSyncExternalStore } from "react";
import { channelText } from "../../features/channels/channel-icon";
import {
  ScheduledList,
  bySendTime,
  needsAttention,
} from "../../features/messages/ScheduleSend";
import type { Navigation } from "../../features/navigation/controller";
import { useChannelList, useRelayConnection } from "../../features/relay/react";
import type {
  ScheduledSend,
  ScheduledSends,
  ScheduledSendsState,
} from "../../features/relay/scheduled-sends";
import type { RelayData } from "../../features/relay/service";
import { ClockIcon } from "../../shared/design-system/icons";
import { CountBadge } from "../../shared/design-system/ui/CountBadge";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { FullPageSurface } from "../../shared/design-system/ui/FullPageSurface";
import {
  PanelHeader,
  PanelHeaderLabel,
} from "../../shared/design-system/ui/PanelHeader";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { scopeOf } from "../reminders/react";
import styles from "./Scheduled.module.css";

const idle: ScheduledSendsState = Object.freeze({
  status: "loading",
  schedules: [],
});
const noSubscribe = () => () => {};
const noState = () => idle;

/** The ready session's scheduled messages, or an empty list while disconnected. */
function useAllScheduled(relay: RelayData) {
  const connection = useRelayConnection(relay);
  const scheduled: ScheduledSends | undefined =
    connection.status === "ready"
      ? connection.session.scheduledSends
      : undefined;
  const state = useSyncExternalStore(
    scheduled?.subscribe ?? noSubscribe,
    scheduled?.snapshot ?? noState,
    scheduled?.snapshot ?? noState,
  );
  return { connection, scheduled, state };
}

/** How many scheduled messages are still to send or to recover. */
export function useScheduledCount(scheduled: ScheduledSends | undefined) {
  const state = useSyncExternalStore(
    scheduled?.subscribe ?? noSubscribe,
    scheduled?.snapshot ?? noState,
    scheduled?.snapshot ?? noState,
  );
  return state.schedules.filter(needsAttention).length;
}

/** The Messages sidebar's Scheduled row, opening the Scheduled page. */
export function ScheduledSidebarRow({
  count,
  selected,
  onOpen,
}: {
  count: number;
  selected: boolean;
  onOpen(): void;
}) {
  return (
    <NavigationItem
      label="All scheduled"
      icon={<ClockIcon size={16} />}
      selected={selected}
      onClick={onOpen}
      trailing={
        <span className={styles.badge}>
          <CountBadge count={count} label={`${count} scheduled`} />
        </span>
      }
    />
  );
}

export function ScheduledPage({
  relay,
  navigator,
}: {
  relay: RelayData;
  navigator: Navigation;
}) {
  const { connection, scheduled, state } = useAllScheduled(relay);
  const { channels } = useChannelList(connection.session.channels);
  const notify = useToastNotification();
  const scope = scopeOf(connection);
  useEffect(() => {
    void scheduled?.refresh();
  }, [scheduled]);
  const items = state.schedules.filter(needsAttention).sort(bySendTime);
  const place = (item: ScheduledSend) => {
    const channel = channels.find((entry) => entry.id === item.channelId);
    if (!channel) return undefined;
    const where =
      channel.channelType === "dm" ? "Direct message" : channelText(channel);
    return item.rootId ? `Thread in ${where}` : where;
  };
  const open = (item: ScheduledSend) => {
    if (!scope || !item.channelId) return;
    void navigator.open({
      version: 1,
      kind: "conversation",
      scope,
      channelId: item.channelId,
      ...(item.rootId ? { threadRootId: item.rootId } : {}),
    });
  };
  return (
    <div className="h-full min-h-0">
      <FullPageSurface aria-label="Scheduled">
        <div data-buzz-ui="" className={styles.page}>
          <PanelHeader
            title={
              <PanelHeaderLabel
                title="Scheduled"
                icon={<ClockIcon size="1rem" />}
              />
            }
          />
          <div className={styles.list}>
            {state.error && (
              <p role="alert" className="text-body-sm text-subtle">
                {state.error}
              </p>
            )}
            {scheduled ? (
              <ScheduledList
                items={items}
                scheduled={scheduled}
                unavailable={state.unavailable === true}
                loading={state.status === "loading"}
                empty="No scheduled messages. Use the clock in any composer to schedule one."
                notify={(title) => notify(title, "success")}
                place={place}
                {...(scope ? { open } : {})}
              />
            ) : (
              <p role="status" className="text-body text-subtle">
                Connect to a community to see your scheduled messages.
              </p>
            )}
          </div>
        </div>
      </FullPageSurface>
    </div>
  );
}
