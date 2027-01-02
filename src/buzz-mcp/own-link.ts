// The check every tool makes of a Buzz link it reads, without the tool set, so
// a plugin's tool can refuse another community's link the same way.
import { relayOrigin } from "../features/communities/destination";
import { parseBuzzLink } from "../features/navigation/buzz-links";

/** A Buzz link `value` names in this relay. A link that names another relay,
 * by its HTTPS origin or its `relay`, throws: it can't be read here. */
export function ownBuzzLink(
  value: string,
  communityOrigin: string | undefined,
) {
  const own = originOf(communityOrigin);
  const link = parseBuzzLink(value, communityOrigin);
  const named = link
    ? link.format === "legacy"
      ? link.communityOrigin
      : undefined
    : linkOrigin(value);
  if (named && named !== own)
    throw new Error(
      `That link is to ${named}; this relay${own ? `, ${own},` : ""} can't read it.`,
    );
  return link;
}

/** The origin of an HTTPS Buzz link served by any relay. */
function linkOrigin(value: string) {
  try {
    const url = new URL(value);
    const origin = url.protocol === "https:" ? originOf(url.origin) : undefined;
    return origin && parseBuzzLink(value, origin) ? origin : undefined;
  } catch {
    return undefined;
  }
}

function originOf(value: string | undefined) {
  if (!value) return undefined;
  try {
    return relayOrigin(value);
  } catch {
    return undefined;
  }
}
