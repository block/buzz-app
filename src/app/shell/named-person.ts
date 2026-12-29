import type { Profile } from "../../features/relay/contracts";
import type { VerifiedProfile } from "../../features/relay/verified-profile";
import { normalizeName } from "../../features/search/person-match";

/**
 * Whether a completed `from:` or `to:` name is exactly one of a person's
 * names: their profile name or handle, their signed profile's when a shared
 * label replaced it, a verified name, or what else they are `called` here.
 * Every name counts whatever this device prefers to show, so the same text
 * names the same people, and the same namesakes, for both operators.
 */
export function isNamed(
  typed: string,
  {
    profile,
    original,
    verified,
    called,
  }: {
    profile?: Profile | undefined;
    original?: Profile | undefined;
    verified?: VerifiedProfile | undefined;
    called?: string | undefined;
  },
): boolean {
  const wanted = normalizeName(typed);
  return (
    !!wanted &&
    [
      profile?.name,
      profile?.username,
      original?.name,
      original?.username,
      verified?.displayName,
      verified?.username,
      verified?.fullName,
      called,
    ].some((name) => name !== undefined && normalizeName(name) === wanted)
  );
}
