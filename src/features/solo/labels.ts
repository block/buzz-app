import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { i18n } from "../localization/service";
import { viewerMember } from "../relay/membership.ts";
import type { ChannelSummary } from "../relay/contracts.ts";

export { SOLO_LABEL, soloLabels } from "./solo-label-protocol.ts";

/** Presentation provenance in the relay's existing NIP-CL labels, never access. */
export const SOLO_NAMED_LABEL = "buzz.session.named";
export const SOLO_ACCESS_DISCLOSURE = msg`Everyone in this community will be able to read this chat’s full history and Canvas, including its workspace folders and agent instructions.`;

const SOLO_SHARE_SINGLE = msg`Everyone in this community can read its full history, Canvas, workspace folders, and agent instructions.`;
const SOLO_SHARE_MULTI = msg`Everyone in this community can read each chat’s full history, Canvas, workspace folders, and agent instructions.`;

export function soloShareDisclosure(multiple = false): string {
  return i18n._(multiple ? SOLO_SHARE_MULTI : SOLO_SHARE_SINGLE);
}

const SOLO_RETAINED_MEMBERS = msg`People who already joined remain members and keep their access until you remove them in People.`;
const SOLO_RETAINED_GUESTS = msg`People who joined while it was View only are members and keep reading until you remove them in People.`;
const SOLO_RETAINED_MEMBERS_UNPLACED = msg`People who already joined remain members and keep their access until you remove them.`;
const SOLO_RETAINED_GUESTS_UNPLACED = msg`People who joined while it was View only are members and keep reading until you remove them.`;

/** The catalog carries the whole sentences; a custom section name stays raw. */
function retainedAccessWarning(
  placed: MessageDescriptor,
  unplaced: MessageDescriptor,
  removalLocation: string | null,
  elsewhere: (place: string) => string,
): string {
  if (removalLocation === "People") return i18n._(placed);
  if (removalLocation === null) return i18n._(unplaced);
  return elsewhere(removalLocation);
}

/** Switching an open Solo chat to Private never removes its members. */
export function soloRetainedAccessWarning(
  base: Pick<ChannelSummary, "visibility" | "joinRole">,
  mayHaveGuestMembers = true,
  removalLocation: string | null = "People",
): string {
  if (base.visibility !== "public") return "";
  if (base.joinRole !== "guest")
    return retainedAccessWarning(
      SOLO_RETAINED_MEMBERS,
      SOLO_RETAINED_MEMBERS_UNPLACED,
      removalLocation,
      (place) =>
        i18n._(
          msg`People who already joined remain members and keep their access until you remove them in ${place}.`,
        ),
    );
  return mayHaveGuestMembers
    ? retainedAccessWarning(
        SOLO_RETAINED_GUESTS,
        SOLO_RETAINED_GUESTS_UNPLACED,
        removalLocation,
        (place) =>
          i18n._(
            msg`People who joined while it was View only are members and keep reading until you remove them in ${place}.`,
          ),
      )
    : "";
}

/** The viewer's own Solo chat: one they created. Anyone else in a shared
 * Solo chat sees its flat treatment and finds it with their own chats. */
export function ownSolo(
  channel:
    | Readonly<{
        channelType?: string | undefined;
        creator?: string | undefined;
      }>
    | undefined,
  viewer: string | undefined,
): boolean {
  return (
    channel?.channelType === "solo" && !!viewer && channel.creator === viewer
  );
}

export function soloChatLinkName(channel: { id: string; name: string }) {
  // Unnamed chats still carry their starting title from the first prompt.
  return channel.name.trim() || channel.id.slice(0, 8);
}

/** The title a link to a Solo chat itself reads by, in its conversation and
 * in previews of it, in place of a channel's `#name`; empty for any other
 * link. `channels` is the session's own list: only a chat the relay has
 * confirmed counts, and a retained copy's `cached` can be out of date. */
export function linkedSoloChatName(
  link: { channelId: string; messageId?: string; threadRootId?: string },
  channels:
    | readonly Pick<ChannelSummary, "id" | "name" | "channelType" | "cached">[]
    | undefined,
) {
  if (link.messageId || link.threadRootId) return "";
  const channel = channels?.find((item) => item.id === link.channelId);
  return channel?.channelType === "solo" && !channel.cached
    ? soloChatLinkName(channel)
    : "";
}

/** The authorized Solo inventory; unknown metadata never implies Solo. */
export function eligibleSolo(
  channel: ChannelSummary,
  viewer: string | undefined,
) {
  return (
    !channel.archived &&
    channel.channelType === "solo" &&
    (!channel.readOnly ||
      ownSolo(channel, viewer) ||
      (!!viewer &&
        channel.viewerRole === "guest" &&
        viewerMember(channel, viewer)))
  );
}
