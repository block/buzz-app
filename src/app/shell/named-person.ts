import { useEffect, useMemo, useState } from "react";
import {
  useVerifiedLookup,
  type VerifiedNamesSession,
} from "../../features/profiles/useVerifiedNames";
import { PROFILE_CACHE_BASE } from "../../features/relay/budget";
import type { Profile } from "../../features/relay/contracts";
import { useProfileGeneration } from "../../features/relay/react";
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

/**
 * Reads the names of `people` that a typed name is checked against. Two people
 * can share a name before both have loaded, so a match counts only once
 * nothing is `pending`. `incomplete` says a read ended with someone's names
 * still unknown, so a namesake may be missing.
 */
export function useNamedPeople(
  session: VerifiedNamesSession,
  people: readonly { pubkey: string }[],
  key: string,
) {
  const { profiles } = session;
  const verified = useVerifiedLookup(session, people, {
    key,
    priority: "foreground",
  });
  const generation = useProfileGeneration(profiles);
  const subjects = people.map(({ pubkey }) => pubkey).join(",");
  const unread = (pubkey: string) =>
    !(profiles.event?.(pubkey) ?? profiles.absent?.(pubkey));
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change starts another read.
  const read = useMemo(
    () => ({ ended: false }),
    [profiles, generation, subjects, key],
  );
  const [, setEnded] = useState<typeof read>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `read` changes with everything this reads.
  useEffect(() => {
    if (!subjects) return;
    let current = true;
    // One pass reads at most as many as the cache holds.
    const wanted = subjects
      .split(",")
      .filter(unread)
      .slice(0, PROFILE_CACHE_BASE);
    void profiles
      .ensure(wanted, "foreground")
      .catch(() => {})
      .then(() => {
        read.ended = true;
        if (current) setEnded(read);
      });
    return () => {
      current = false;
    };
  }, [read]);
  const missing = people.some(({ pubkey }) => unread(pubkey));
  const pending = verified.pending || (missing && !read.ended);
  return {
    names: verified.names,
    pending,
    incomplete: !pending && (verified.incomplete || missing),
  };
}
