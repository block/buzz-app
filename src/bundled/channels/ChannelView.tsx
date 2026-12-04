import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { readingDocumentActive } from "../../features/messages/use-reading";
import {
  ContributionBoundary,
  contributionKey,
} from "../../features/conversation/ContributionBoundary";
import type {
  ChannelView,
  ContributionReader,
} from "../../features/conversation/contracts";
import type { PageNavigation } from "../../features/navigation/service";
import type { ChannelSummary } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import type { Contribution } from "../../plugins/contributions";
import styles from "./Channels.module.css";
import { channelHasUnread } from "./useSidebarFilters";

const empty: readonly Contribution<ChannelView>[] = [];
const noViews: ContributionReader<ChannelView> = {
  snapshot: () => empty,
  subscribe: () => () => {},
};

/** The view claiming one of `channel`'s labels; the lowest contribution key wins. */
export function channelViewFor(
  entries: readonly Contribution<ChannelView>[],
  channel: Readonly<{ labels?: readonly string[] | undefined }> | undefined,
) {
  const labels = channel?.labels ?? [];
  return entries
    .filter((entry) => labels.includes(entry.label))
    .sort((a, b) => (a.key < b.key ? -1 : 1))[0];
}

export function useChannelView(
  registry: ContributionReader<ChannelView> = noViews,
  channel: ChannelSummary | undefined,
) {
  const entries = useSyncExternalStore(registry.subscribe, registry.snapshot);
  return channelViewFor(entries, channel);
}

/** What the host calls `channel`: its view's noun, else "channel". */
export const channelNoun = (
  channel: Readonly<{ labels?: readonly string[] | undefined }> | undefined,
  views: readonly Contribution<ChannelView>[] = empty,
) => channelViewFor(views, channel)?.noun ?? "channel";

export const capitalized = (noun: string) =>
  `${noun.charAt(0).toUpperCase()}${noun.slice(1)}`;

/** A plugin's content in place of the channel's timeline, which `fallback`
 * shows again if the view fails. A new plugin revision tries the view again. */
export function ChannelContentView({
  entry,
  channel,
  session,
  navigation,
  fallback,
}: {
  entry: Contribution<ChannelView>;
  channel: ChannelSummary;
  session: RelaySession;
  navigation: PageNavigation | undefined;
  fallback: ReactNode;
}) {
  return (
    <ContributionBoundary key={contributionKey(entry)} fallback={fallback}>
      <MountedView
        entry={entry}
        channel={channel}
        session={session}
        navigation={navigation}
      />
    </ContributionBoundary>
  );
}

function MountedView({
  entry,
  channel,
  session,
  navigation,
}: {
  entry: Contribution<ChannelView>;
  channel: ChannelSummary;
  session: RelaySession;
  navigation: PageNavigation | undefined;
}) {
  useReadWhileShown(session, channel.id);
  useEffect(() => {
    // As the timeline does: only the canonical conversation attempt opens it.
    if (navigation?.target.kind === "conversation")
      navigation.complete({ status: "opened" });
  }, [navigation]);
  const Component = entry.component;
  return (
    <section aria-label={entry.title} className={styles.conversationBody}>
      <Component channel={channel} />
    </section>
  );
}

/** The view shows the whole channel, so it reads it on open and as messages
 * arrive while the window is active. */
function useReadWhileShown(session: RelaySession, channelId: string) {
  const { unread } = session;
  const observed = useSyncExternalStore(
    (listener) => unread.subscribe({ kind: "channel", channelId }, listener),
    () => unread.snapshot({ kind: "channel", channelId }).observedCount ?? 0,
  );
  useEffect(() => {
    if (!readingDocumentActive()) return;
    if (observed > 0 || channelHasUnread(unread, channelId))
      unread.markChannelRead(channelId).catch(() => {});
  }, [observed, unread, channelId]);
}
