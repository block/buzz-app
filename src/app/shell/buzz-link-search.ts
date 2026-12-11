import type {
  ChannelReference,
  ChannelSummary,
  Profile,
} from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import {
  parseSearchBuzzLink,
  type SearchBuzzLink,
} from "../../features/navigation/buzz-links";
import { namedChannel } from "../../features/conversation/channel-reference";
import { channelIcon } from "../../features/channels/channel-icon";
import { directMessageWith } from "../../features/direct-messages/message-person";
import {
  addToBuzzLink,
  agentCardLinkId,
} from "../../features/agents/agent-card";
import { knownAgentPubkeys } from "../../features/agents/known";
import { avatarMedia } from "../../shared/avatar-source";
import { formatPublicKey } from "../../shared/identity/public-key";
import {
  ChatCircleIcon,
  GearIcon,
  LockIcon,
  PuzzleIcon,
  RobotIcon,
  ThreadIcon,
  UserIcon,
} from "../../shared/design-system/icons/index";
import type { SearchDestination, SearchGroup } from "./SearchChoices";

const OPEN_LINK_PREFIX = "/open/";

/** Recognize a relay's public HTTPS `/open/<rest>` front for the active
 * community, rewriting it to `buzz://<rest>`. Matches `block/buzz`'s `/open/`
 * SPA, which forwards only navigation links (`message`, `channel`, `dm/new`,
 * plus git entities already excluded from search). */
function relayOpenLink(
  href: string,
  communityOrigin: string | undefined,
): Readonly<{ href: string; link: SearchBuzzLink }> | null {
  if (!communityOrigin) return null;
  try {
    const url = new URL(href);
    const origin = new URL(communityOrigin).origin;
    if (
      url.origin !== origin ||
      url.username ||
      url.password ||
      url.hash ||
      !url.pathname.startsWith(OPEN_LINK_PREFIX)
    )
      return null;
    const rest = url.pathname.slice(OPEN_LINK_PREFIX.length);
    if (!rest) return null;
    const parsed = parseSearchBuzzLink(`buzz://${rest}${url.search}`);
    if (
      !parsed ||
      (parsed.link.format !== "legacy" && parsed.link.format !== "new-message")
    )
      return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Parse a pasted `buzz://` navigation link, an HTTPS `/open/` link for the
 * active community, or a Builderlab agent-card share link that search can jump
 * straight to. */
export function parseSearchLink(
  input: string,
  communityOrigin?: string,
): Readonly<{ href: string; link: SearchBuzzLink }> | null {
  const direct = parseSearchBuzzLink(input);
  if (direct) return direct;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const open = relayOpenLink(trimmed, communityOrigin);
  if (open) return open;
  const card = agentCardLinkId(trimmed);
  return card
    ? { href: addToBuzzLink(card), link: { format: "agent-card", card } }
    : null;
}

/** Build the single direct-jump SearchGroup for a pasted `buzz://` link.
 * Bypasses `choose()` intentionally so raw `buzz://` URLs aren't stored in
 * recent searches or usage ranking. */
export function buildBuzzLinkGroup({
  href,
  link,
  channels,
  channel,
  channelRef,
  profiles,
  pages,
  agentIdentities,
  media,
  resolveName,
  conversationName,
  onOpen,
  onOpenConversation,
}: {
  href: string;
  link: SearchBuzzLink;
  channels: readonly ChannelSummary[];
  channel: ChannelSummary | undefined;
  channelRef: ChannelReference;
  profiles: ReadonlyMap<string, Profile>;
  pages: readonly Pick<SearchDestination, "key" | "label" | "icon" | "image">[];
  agentIdentities: readonly { pubkey: string; name: string }[];
  media: RelaySession["media"];
  resolveName: (pubkey: string, fallback: string) => string;
  conversationName: (channel: ChannelSummary) => string;
  onOpen: (href: string) => void;
  onOpenConversation: (channelId: string) => void;
}): SearchGroup {
  const run = () => onOpen(href);
  const row = (
    destination: Omit<SearchDestination, "key" | "run">,
    handler = run,
  ): SearchGroup => ({
    label: "Link",
    tone: destination.kind,
    destinations: [{ key: `buzz-link:${href}`, ...destination, run: handler }],
  });

  if (link.format === "legacy") {
    const found = namedChannel(channelRef);
    const withheld = !channel && channelRef.state === "withheld";
    if (link.messageId) {
      const channelTitle = channel
        ? channel.channelType !== "dm" && channel.channelType !== "solo"
          ? `#${channel.name}`
          : conversationName(channel)
        : found
          ? `#${found.name}`
          : undefined;
      const thread = !!link.threadRootId;
      return row(
        {
          label: channelTitle
            ? thread
              ? `Thread in ${channelTitle}`
              : `Message in ${channelTitle}`
            : withheld
              ? thread
                ? "Thread in private channel"
                : "Message in private channel"
              : thread
                ? "Open thread"
                : "Open message",
          detail: thread ? "Thread link" : "Message link",
          icon: withheld ? LockIcon : thread ? ThreadIcon : ChatCircleIcon,
          kind: "message",
          // A withheld link has nowhere to go until recheck admits it.
          action: withheld
            ? undefined
            : thread
              ? "Open thread"
              : "Open message",
          peek: {
            kind: "buzz-message",
            channelId: link.channelId,
            messageId: link.messageId,
          },
        },
        withheld ? () => {} : run,
      );
    }
    if (channel) {
      const kind =
        channel.channelType === "dm"
          ? "person"
          : channel.channelType === "solo"
            ? "chat"
            : "channel";
      return row({
        label: conversationName(channel),
        detail:
          channel.description?.trim() ||
          (channel.channelType === "dm"
            ? "Direct message"
            : channel.channelType === "solo"
              ? "Chat"
              : channel.private
                ? "Private channel"
                : "Channel"),
        icon: channelIcon(channel),
        kind,
        action: "Open conversation",
        peek: {
          kind: "channel",
          channelId: link.channelId,
          about: channel.description,
        },
      });
    }
    return row(
      {
        label: found
          ? found.name
          : withheld
            ? "Private channel"
            : "Open channel",
        detail: found
          ? found.private
            ? "Private channel"
            : "Public channel"
          : "Channel link",
        icon: withheld
          ? LockIcon
          : channelIcon(found?.private ? { private: true } : undefined),
        kind: "channel",
        action: withheld ? undefined : "Open channel",
        peek: { kind: "buzz-channel", channelId: link.channelId },
      },
      withheld ? () => {} : run,
    );
  }

  if (link.format === "new-message") {
    const profile = profiles.get(link.to);
    const name =
      profile && !profile.nameIsFallback
        ? resolveName(link.to, profile.name)
        : (formatPublicKey(link.to) ?? "New message");
    const isAgent = knownAgentPubkeys(profiles, {
      definitions: [],
      identities: agentIdentities,
    }).has(link.to);
    const dm = directMessageWith(channels, link.to);
    return row(
      {
        label: name,
        detail: dm ? "Direct message" : "New direct message",
        icon: UserIcon,
        kind: "person",
        avatar: {
          src: avatarMedia(profile?.picture, media),
          shape: isAgent ? "squircle" : "circle",
          name,
        },
        action: dm ? "Open direct message" : "Start direct message",
        // Preview an existing DM with this person; never show unrelated channel
        // messages when starting a brand-new DM.
        peek: dm
          ? { kind: "channel", channelId: dm.id, about: dm.description }
          : undefined,
      },
      dm ? () => onOpenConversation(dm.id) : run,
    );
  }

  if (link.format === "plugin") {
    const page = pages.find((item) =>
      link.pageId
        ? item.key === `${link.pluginId}/${link.pageId}`
        : item.key.startsWith(`${link.pluginId}/`),
    );
    return row({
      label:
        page?.label ??
        (link.pageId ? `${link.pluginId} / ${link.pageId}` : link.pluginId),
      detail: "Plugin",
      icon: page?.icon ?? PuzzleIcon,
      image: page?.image,
      kind: "plugin",
      action: page ? `Open ${page.label}` : "Open plugin",
    });
  }

  if (link.format === "settings")
    return row({
      label: "Settings",
      detail: link.section
        ? link.provider
          ? `${link.section} · ${link.provider}`
          : link.section
        : "Buzz settings",
      icon: GearIcon,
      kind: "page",
      action: "Open Settings",
    });

  return row({
    label: "New agent",
    detail: link.card,
    icon: RobotIcon,
    kind: "agent",
    action: "Open agent card",
  });
}
