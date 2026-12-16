import { useCallback, useSyncExternalStore } from "react";
import type { ChannelSummary } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import { ownSolo } from "../../features/solo/labels";
import { avatarMedia } from "../../shared/avatar-source";
import { UsersIcon } from "../../shared/design-system/icons";
import { Avatar } from "../../shared/design-system/ui/Avatar";

/** Unknown classification is not evidence of a private conversation. Only a
 * verified current roster plus a known non-agent profile supplies Shared.
 * Each row selects only its boolean: the profile and agent snapshots change
 * identity on any update, so reading them directly re-renders every row. */
export function useSharedWithPeople(
  session: RelaySession,
  channel: ChannelSummary | undefined,
) {
  const { profiles, agentChoices, memberAdministration, viewer } = session;
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = [
        profiles.subscribe(listener),
        agentChoices.subscribe(listener),
        memberAdministration.subscribe(listener),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    [profiles, agentChoices, memberAdministration],
  );
  const shared = useCallback(() => {
    if (!channel || channel.cached) return false;
    const known = profiles.snapshot();
    const { identities } = agentChoices.snapshot();
    const roles = memberAdministration.snapshot(channel.id);
    return (
      channel.members?.some((key) => {
        const profile = known.get(key);
        return (
          key !== viewer &&
          roles?.authority.roles[key] !== "bot" &&
          !!profile &&
          !profile.isAgent &&
          !profile.nameIsFallback &&
          !identities.some((agent) => agent.pubkey === key)
        );
      }) ?? false
    );
  }, [channel, profiles, agentChoices, memberAdministration, viewer]);
  return useSyncExternalStore(subscribe, shared, shared);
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

/** Marks a chat shared with people. It is not a control: sharing opens from
 * the row's menu or the chat's header. The row's select button is described by
 * it through `soloSharedMarkId`. */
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
  const shared = useSharedWithPeople(session, channel);
  if (!channel || !shared) return null;
  return (
    <span data-solo-shared="">
      <UsersIcon size={16} aria-hidden="true" />
      <span id={soloSharedMarkId(channel.id)} hidden>
        Shared
      </span>
    </span>
  );
}
