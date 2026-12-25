import { communityDestination, relayOrigin } from "../communities/destination";
import type { ClientSnapshot, Membership } from "../communities/service";
import { buzzLinkTarget, parseBuzzLink } from "./buzz-links";
import type { Navigation } from "./controller";
import type { NavigationScope, OpenTarget } from "./targets";

type Memberships = readonly Pick<Membership, "id">[];

/** The community a link names itself: an HTTPS link's own origin, or the
 * `relay` of a message link. Undefined for a link that names none. */
export function namedOrigin(href: string): string | undefined {
  try {
    const url = new URL(href);
    if (url.protocol === "https:") return relayOrigin(url.origin);
  } catch {
    return undefined;
  }
  const link = parseBuzzLink(href);
  return link?.format === "legacy" ? link.communityOrigin : undefined;
}

/** The viewer's scope in the joined community at `origin`, if any. */
export function joinedScope(
  memberships: Memberships,
  viewer: string,
  origin: string,
): NavigationScope | undefined {
  for (const membership of memberships) {
    try {
      const communityOrigin = communityDestination(membership.id).url;
      if (relayOrigin(communityOrigin) === origin)
        return { viewer, communityOrigin };
    } catch {}
  }
  return undefined;
}

export type JoinedLinks = Readonly<{
  /** A link's destination in the joined community it names, or null. */
  target(href: string, viewer: string): OpenTarget | null;
}>;

export function createJoinedLinks(communities: {
  snapshot(): Pick<ClientSnapshot, "viewer" | "memberships">;
}): JoinedLinks {
  return {
    target(href, viewer) {
      const origin = namedOrigin(href);
      const { viewer: current, memberships } = communities.snapshot();
      const scope =
        origin && current === viewer
          ? joinedScope(memberships, viewer, origin)
          : undefined;
      return scope ? buzzLinkTarget(href, scope) : null;
    },
  };
}

/** A link's message in the joined community it names, or null. Hosts that
 * leave another community's pages to the browser admit only these. */
export function joinedMessageTarget(
  links: JoinedLinks | undefined,
  href: string,
  viewer: string,
): OpenTarget | null {
  const target = links?.target(href, viewer);
  return target?.kind === "conversation" && target.messageId ? target : null;
}

/** Opens a link from a host that places its own community's links with
 * `here`. A link naming another joined community opens there instead. */
export function openJoinedLink(
  links: JoinedLinks | undefined,
  navigation: Pick<Navigation, "open">,
  url: string,
  viewer: string,
  here: () => boolean,
): boolean {
  if (here()) return true;
  const target = links?.target(url, viewer);
  if (!target) return false;
  void navigation.open(target);
  return true;
}
