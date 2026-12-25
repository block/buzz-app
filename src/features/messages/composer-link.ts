import { parseBuzzLink } from "../navigation/buzz-links";
import { profileKey } from "../profiles/target";
import { safeLinkUrl } from "../relay/message-content";

/** Match message navigation policy; never put an unchecked href in the editor. */
export function composerLinkUrl(
  value: string,
  allowProfile = false,
): string | undefined {
  const href = value.trim();
  return parseBuzzLink(href) || (allowProfile && profileKey(href))
    ? href
    : safeLinkUrl(href);
}
