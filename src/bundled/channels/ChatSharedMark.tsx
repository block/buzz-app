import { useSyncExternalStore } from "react";
import { useAgentIdentities } from "../../features/agents/use-known";
import type { ChannelSummary } from "../../features/relay/contracts";
import { useHeaderChannel } from "../../features/relay/listed-channel";
import type { RelaySession } from "../../features/relay/session";
import { ownSolo } from "../../features/solo/labels";
import { avatarMedia } from "../../shared/avatar-source";
import { GlobeIcon, UsersIcon } from "../../shared/design-system/icons";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { RowEndMark } from "./RowEnd";

/** View only and Public chats are readable by the whole community. A pending
 * classification is not evidence; a cached Public one still warns. */
const visibleToCommunity = (channel: ChannelSummary | undefined) =>
  channel?.channelType === "solo" &&
  channel.visibility === "public" &&
  !channel.metadataPending;

/** The roster that can prove a chat is shared: a verified current one. */
const sharedRoster = (channel: ChannelSummary | undefined) =>
  channel?.channelType === "solo" && !channel.cached
    ? channel.members
    : undefined;

const sharingMarks = {
  community: { Icon: GlobeIcon, label: "Anyone in the community can view" },
  people: { Icon: UsersIcon, label: "Shared with people" },
} as const;

export type ChatSharing = (typeof sharingMarks)[keyof typeof sharingMarks];

/** How far a chat reaches beyond its owner: the whole community outranks the
 * people added to it. Only a known non-agent profile counts as a person, and
 * unknown is not evidence of a private chat. Selects the answer, so profile
 * traffic re-renders only when it changes. */
function useSharing(
  session: RelaySession,
  channelId: string | undefined,
  roster: readonly string[] | undefined,
  community: boolean,
): ChatSharing | undefined {
  const identities = useAgentIdentities(session);
  const withPeople = () => {
    if (!channelId || !roster) return false;
    const profiles = session.profiles.snapshot();
    const roles =
      session.memberAdministration.snapshot(channelId)?.authority.roles;
    return roster.some((key) => {
      const profile = profiles.get(key);
      return (
        key !== session.viewer &&
        roles?.[key] !== "bot" &&
        !!profile &&
        !profile.isAgent &&
        !profile.nameIsFallback &&
        !identities.some((agent) => agent.pubkey === key)
      );
    });
  };
  useSyncExternalStore(session.profiles.subscribe, withPeople);
  const people = useSyncExternalStore(
    session.memberAdministration.subscribe,
    withPeople,
  );
  if (community) return sharingMarks.community;
  return people ? sharingMarks.people : undefined;
}

/** A chat's sharing for its sidebar row, which already holds its summary. */
export const useChatSharing = (
  session: RelaySession,
  channel: ChannelSummary | undefined,
) =>
  useSharing(
    session,
    channel?.id,
    sharedRoster(channel),
    visibleToCommunity(channel),
  );

/** The same sharing for a header, which follows single facts about its chat
 * rather than the summary every message replaces. */
export const useHeaderChatSharing = (
  session: RelaySession,
  channelId: string,
) =>
  useSharing(
    session,
    channelId,
    useHeaderChannel(session.channels, channelId, sharedRoster),
    useHeaderChannel(session.channels, channelId, visibleToCommunity),
  );

/** The person whose Solo chat another member is viewing. Absent in the
 * viewer's own chats and until the creator's profile is known. */
export function useSoloOwner(
  session: RelaySession,
  channel: ChannelSummary | undefined,
) {
  const profiles = useSyncExternalStore(
    session.profiles.subscribe,
    session.profiles.snapshot,
  );
  const creator = channel?.creator;
  if (
    channel?.channelType !== "solo" ||
    !creator ||
    ownSolo(channel, session.viewer)
  )
    return undefined;
  const profile = profiles.get(creator);
  if (!profile || profile.nameIsFallback) return undefined;
  return {
    name: profile.name,
    picture: avatarMedia(profile.picture, session.media),
  };
}

export const soloOwnerLabel = (owner: { name: string }) =>
  `${owner.name}’s chat`;

export function SoloOwnerAvatar({
  owner,
}: {
  owner: { name: string; picture?: string | undefined };
}) {
  return (
    <Avatar src={owner.picture} alt="" fallback={owner.name} size="compact" />
  );
}

/** Marks a chat shared with people or open to the whole community, at the end
 * of its row. It is not a control: sharing opens from the row's menu or the
 * chat's header. The row's select button is described by it through
 * `soloSharedMarkId`. */
export const soloSharedMarkId = (channelId: string) =>
  `solo-shared-${channelId}`;

export function ChatSharedMark({
  session,
  channel,
}: {
  session: RelaySession;
  channel: ChannelSummary | undefined;
}) {
  // Ownership is shown inside the chat, not as a mark on its row.
  const sharing = useChatSharing(session, channel);
  if (!channel || !sharing) return null;
  return (
    <RowEndMark data-solo-shared="">
      <sharing.Icon size={16} aria-hidden="true" />
      <span id={soloSharedMarkId(channel.id)} hidden>
        {sharing.label}
      </span>
    </RowEndMark>
  );
}

/** A Solo tile's artwork. A tile has no row end, so its one icon says who can
 * see the chat. */
export function SoloTileIcon({
  session,
  channel,
  fallback: Fallback,
}: {
  session: RelaySession;
  channel: ChannelSummary;
  fallback: typeof GlobeIcon;
}) {
  const sharing = useChatSharing(session, channel);
  const Icon = sharing?.Icon ?? Fallback;
  return (
    <>
      <Icon size={20} />
      {sharing && (
        <span id={soloSharedMarkId(channel.id)} hidden>
          {sharing.label}
        </span>
      )}
    </>
  );
}

/** The same words after a tile's name, in its hint. */
export function SoloTileSharing({
  session,
  channel,
}: {
  session: RelaySession;
  channel: ChannelSummary;
}) {
  const sharing = useChatSharing(session, channel);
  return sharing ? ` · ${sharing.label}` : null;
}
