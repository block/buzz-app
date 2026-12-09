import { useEffect, useMemo, useSyncExternalStore } from "react";
import { MessageLink } from "../../features/conversation/MessageLink";
import { MessageMarkdown } from "../../features/messages/MessageMarkdown";
import { useReferenceDirectory } from "../../features/messages/ReferenceText";
import { buzzLinkTarget } from "../../features/navigation/buzz-links";
import { foldMessages } from "../../features/relay/fold";
import { channelIcon } from "../../features/channels/channel-icon";
import {
  ScheduledList,
  bySendTime,
  needsAttention,
  requestScheduledEdit,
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

/** Sidebar count of scheduled messages still to send or to recover. */
export function ScheduledBadge({ relay }: { relay: RelayData }) {
  const { state } = useAllScheduled(relay);
  const count = state.schedules.filter(needsAttention).length;
  return count ? (
    <span className={styles.badge}>
      <CountBadge count={count} label={`${count} scheduled`} />
    </span>
  ) : null;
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
  const session = connection.session;
  const directory = useReferenceDirectory(session);
  const items = useMemo(
    () => state.schedules.filter(needsAttention).sort(bySendTime),
    [state.schedules],
  );
  // Each scheduled message as its conversation will show it.
  const rows = useMemo(
    () =>
      new Map(
        items.flatMap((item) => {
          const row =
            item.message &&
            item.channelId &&
            foldMessages(item.channelId, "", [item.message], {
              includeReplies: true,
            })[0];
          return row ? [[item.id, row] as const] : [];
        }),
      ),
    [items],
  );
  const openLink = (url: string) => {
    const target = scope && buzzLinkTarget(url, scope);
    if (!target) return false;
    void navigator.open(target);
    return true;
  };
  const place = (item: ScheduledSend) => {
    const channel = channels.find((entry) => entry.id === item.channelId);
    if (!channel) return undefined;
    const where =
      channel.channelType === "dm" ? "Direct message" : channel.name;
    const Icon = channelIcon(channel);
    const query = new URLSearchParams({ channel: channel.id });
    if (item.rootId) {
      query.set("id", item.rootId);
      query.set("thread", item.rootId);
    }
    return (
      <span className={styles.place}>
        <Icon size={12} aria-hidden="true" />
        <MessageLink
          url={
            item.rootId
              ? `buzz://message?${query}`
              : `buzz://channel/${encodeURIComponent(channel.id)}`
          }
          label={item.rootId ? `Thread in ${where}` : where}
          registry={undefined}
          onOpenLink={openLink}
          session={session}
          scope={connection.scope}
          channelPrivate={!!channel.private}
        />
      </span>
    );
  };
  const body = (item: ScheduledSend) => {
    const row = rows.get(item.id);
    return (
      row && (
        <div className="text-body">
          <MessageMarkdown
            row={row}
            directory={directory}
            session={session}
            scope={connection.scope}
            media={session.media}
            onOpenLink={openLink}
          />
        </div>
      )
    );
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
                body={body}
                {...(scope ? { open } : {})}
                edit={(item) => {
                  requestScheduledEdit(item);
                  open(item);
                }}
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
