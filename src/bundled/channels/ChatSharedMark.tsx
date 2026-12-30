import { useSyncExternalStore } from "react";
import { useAgentIdentities } from "../../features/agents/use-known";
import { communityAccessLabel } from "../../features/channels/general-access";
import type { ChannelSummary } from "../../features/relay/contracts";
import { useHeaderChannel } from "../../features/relay/listed-channel";
import type { RelaySession } from "../../features/relay/session";
import { ownSolo } from "../../features/solo/labels";
import { avatarMedia } from "../../shared/avatar-source";
import { GlobeIcon, UsersIcon } from "../../shared/design-system/icons";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { Tooltip } from "../../shared/design-system/ui/Tooltip";
import { RowEndMark } from "./RowEnd";

/** What the whole community can do in a View only or Public chat. A pending
 * classification is not evidence; a cached Public one still warns. */
const communityReach = (channel: ChannelSummary | undefined) =>
  channel?.channelType === "solo" &&
  channel.visibility === "public" &&
  !channel.metadataPending
    ? communityAccessLabel(channel.joinRole)
    : undefined;

/** The roster that can prove a chat is shared: a verified current one. */
const sharedRoster = (channel: ChannelSummary | undefined) =>
  channel?.channelType === "solo" && !channel.cached
    ? channel.members
    : undefined;

export type ChatSharing = { Icon: typeof GlobeIcon; label: string };

/** Who is in a chat besides the viewer: people, only the viewer's own agents,
 * agents that may answer to someone else, or not known yet. Only a known
 * non-agent profile counts as a person, only a signed owner makes an agent the
 * viewer's, and one member without evidence either way keeps the answer
 * unknown. Selects the answer, so profile traffic re-renders only when it
 * changes. */
function useCompany(
  session: RelaySession,
  channelId: string | undefined,
  roster: readonly string[] | undefined,
): "people" | "own" | "agents" | undefined {
  const identities = useAgentIdentities(session);
  const company = () => {
    if (!channelId || !roster) return undefined;
    const profiles = session.profiles.snapshot();
    const roles =
      session.memberAdministration.snapshot(channelId)?.authority.roles;
    let unknown = false;
    let own = true;
    for (const key of roster) {
      if (key === session.viewer) continue;
      const profile = profiles.get(key);
      if (
        roles?.[key] === "bot" ||
        profile?.isAgent ||
        identities.some((identity) => identity.pubkey === key)
      ) {
        own &&= session.profiles.owner?.(key) === session.viewer;
        continue;
      }
      if (profile && !profile.nameIsFallback) return "people";
      unknown = true;
    }
    return unknown ? undefined : own ? "own" : "agents";
  };
  useSyncExternalStore(session.profiles.subscribe, company);
  return useSyncExternalStore(session.memberAdministration.subscribe, company);
}

/** How far a chat reaches beyond its owner: the whole community outranks the
 * people added to it. */
const sharingOf = (
  community: string | undefined,
  company: ReturnType<typeof useCompany>,
): ChatSharing | undefined =>
  community
    ? { Icon: GlobeIcon, label: community }
    : company === "people"
      ? { Icon: UsersIcon, label: "Shared with people" }
      : undefined;

/** A chat's sharing for its sidebar row, which already holds its summary. */
export const useChatSharing = (
  session: RelaySession,
  channel: ChannelSummary | undefined,
) =>
  sharingOf(
    communityReach(channel),
    useCompany(session, channel?.id, sharedRoster(channel)),
  );

/** The same sharing for a header, which follows single facts about its chat
 * rather than the summary every message replaces. `onlyYou` is the viewer's
 * own chat, confirmed private with no one but their own agents in it; it stays
 * false until all of that is known. */
export function useHeaderChatSharing(session: RelaySession, channelId: string) {
  const { channels, viewer } = session;
  const company = useCompany(
    session,
    channelId,
    useHeaderChannel(channels, channelId, sharedRoster),
  );
  const community = useHeaderChannel(channels, channelId, communityReach);
  const ownPrivate = useHeaderChannel(
    channels,
    channelId,
    (channel) =>
      ownSolo(channel, viewer) &&
      channel?.visibility === "private" &&
      !channel.metadataPending &&
      !channel.metadataCached,
  );
  return {
    sharing: sharingOf(community, company),
    onlyYou: ownPrivate && company === "own",
  };
}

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
 * of its row, with a hint that says which. It is not a control: sharing opens
 * from the row's menu or the chat's header. The row's select button is
 * described by it through `soloSharedMarkId`. */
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
    <Tooltip content={sharing.label}>
      <RowEndMark data-solo-shared="">
        <sharing.Icon size={16} aria-hidden="true" />
        <span id={soloSharedMarkId(channel.id)} hidden>
          {sharing.label}
        </span>
      </RowEndMark>
    </Tooltip>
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
