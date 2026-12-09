import { useMemo, type ComponentProps } from "react";
import { channelIcon } from "../channels/channel-icon";
import { MessageLink } from "../conversation/MessageLink";
import { foldMessages } from "../relay/fold";
import { useChannelList } from "../relay/react";
import type { ScheduledSend } from "../relay/scheduled-sends";
import type { RelaySession } from "../relay/session";
import { MessageMarkdown } from "./MessageMarkdown";
import { useReferenceDirectory } from "./ReferenceText";
import { ScheduledList } from "./ScheduleSend";
import styles from "./ScheduleSend.module.css";

/** Scheduled messages rendered as their conversations will show them: one
 * list for the Scheduled page and the composer's dialog, which passes only
 * its conversation's items. */
export function ScheduledMessages({
  session,
  scope,
  onOpenLink,
  ...list
}: {
  session: RelaySession;
  scope: string | undefined;
  onOpenLink(url: string): boolean;
} & Omit<ComponentProps<typeof ScheduledList>, "place" | "body">) {
  const { channels } = useChannelList(session.channels);
  const directory = useReferenceDirectory(session);
  const rows = useMemo(
    () =>
      new Map(
        list.items.flatMap((item) => {
          const row =
            item.message &&
            item.channelId &&
            foldMessages(item.channelId, "", [item.message], {
              includeReplies: true,
            })[0];
          return row ? [[item.id, row] as const] : [];
        }),
      ),
    [list.items],
  );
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
          onOpenLink={onOpenLink}
          session={session}
          scope={scope}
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
            scope={scope}
            media={session.media}
            onOpenLink={onOpenLink}
          />
        </div>
      )
    );
  };
  return <ScheduledList {...list} place={place} body={body} />;
}
