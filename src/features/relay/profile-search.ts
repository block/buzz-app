import { PROFILE_CACHE_BASE } from "./budget";
import { ReadError } from "./errors";
import type { Profile } from "./contracts";
import { newer, type RelayEvent } from "./events";
import type { ProfileDirectory } from "./profile-directory";
import { foldProfiles } from "./profiles";
import type { RelayReader } from "./reader";
import {
  verifiedProfile,
  verifiedProfileSubject,
  type VerifiedProfileAuthority,
} from "./verified-profile";

/** The relay's `POST /profiles/search` page-size ceiling. */
export const PROFILE_SEARCH_MAX = 100;
/** The relay's highest page, the same as its NIP-50 search. */
export const PROFILE_SEARCH_PAGES = 1000;
/** The relay's longest accepted trimmed query, in Unicode code points (Rust
 * `chars()`). A longer query goes to NIP-50 search, which has no such limit. */
export const PROFILE_SEARCH_QUERY_MAX = 100;

export type ProfileSearchOptions = {
  /** Results per page. */
  limit: number;
  /** 1-based page of `limit` results; NIP-50 gets it only when given. */
  page?: number;
  signal: AbortSignal;
  priority?: "foreground" | "background";
};

/** /profiles/search ranks people with any equal name before prefix-only
 * matches. Names determine how far to page, never who owns the username. */
function pastExactNames(
  username: string,
  events: readonly RelayEvent[],
  people: ReadonlyMap<string, RelayEvent | undefined>,
) {
  const equal = (value: unknown) =>
    typeof value === "string" && value.trim().toLowerCase() === username;
  const exact = new Set<string>();
  for (const event of events) {
    if (event.kind !== 0) continue;
    try {
      const profile = JSON.parse(event.content);
      if (equal(profile?.name) || equal(profile?.display_name))
        exact.add(event.pubkey);
    } catch {
      // Invalid kind:0 JSON contributes no searchable names.
    }
  }
  for (const [pubkey, head] of people) {
    if (exact.has(pubkey)) continue;
    if (
      !head?.tags.some(
        ([name, value]) =>
          (name === "username" ||
            name === "display_name" ||
            name === "full_name") &&
          equal(value),
      )
    )
      return true;
  }
  return false;
}

/** How long a relay's 404 or 405 keeps searches on NIP-50 before the endpoint
 * is tried again. A relay upgraded while the app runs is used within this time. */
export const PROFILE_SEARCH_RETRY_MS = 5 * 60_000;
/** How long a search's verified answer stands in for a read: a page names
 * its rows right after it settles. */
export const PROFILE_SEARCH_HEADS_MS = 30_000;

/** Finds people by profile name. Uses the relay's name-only endpoint, which
 * applies the NIP-50 prefix rule and paging to just `name` and `display_name`.
 * NIP-50 search over kind:0 matches the whole profile JSON, so text in avatar
 * data URLs, `about` or `nip05` can fill its pages and hide a real name match.
 *
 * A relay without the endpoint answers 404 or 405. That search then uses
 * NIP-50, and so do later ones for {@link PROFILE_SEARCH_RETRY_MS}; after that
 * the endpoint is tried again. A relay that loses the endpoint falls back the
 * same way.
 *
 * Both searches go through the given reader, which owns their deadline,
 * cancellation and stale-result checks.
 *
 * Where the authority is `searchable`, the endpoint also returns each found
 * person's current verified head, and none when they have none. Those
 * answers are kept, a page at a time, for {@link verifiedHeads}. A person it
 * found who has no kind:0 is returned as their head, so the result has one
 * event per person; {@link searchedProfiles} reads it. The NIP-50 fallback
 * returns kind:0 only. */
export function createProfileSearch(
  fallback: RelayReader,
  now: () => number = Date.now,
  authority: () => VerifiedProfileAuthority | undefined = () => undefined,
) {
  let fallbackUntil = Number.NEGATIVE_INFINITY;
  const answers = new Map<
    string,
    { authority: VerifiedProfileAuthority; at: number; head?: RelayEvent }
  >();
  function heads(
    events: readonly RelayEvent[],
    current: VerifiedProfileAuthority,
  ) {
    const page = new Map<string, RelayEvent | undefined>();
    for (const event of events) {
      if (event.kind === 0 && !page.has(event.pubkey))
        page.set(event.pubkey, undefined);
      const subject = verifiedProfileSubject(event, current);
      if (subject) page.set(subject, newer(page.get(subject), event));
    }
    return page;
  }
  /** Keeps the page's answers, and returns each found person's head. */
  function keep(events: readonly RelayEvent[]) {
    const current = authority();
    if (!current?.searchable) return new Map<string, RelayEvent | undefined>();
    const page = heads(events, current);
    const at = now();
    for (const [pubkey, head] of page) {
      answers.delete(pubkey);
      answers.set(pubkey, {
        authority: current,
        at,
        ...(head ? { head } : {}),
      });
    }
    for (const pubkey of answers.keys()) {
      if (answers.size <= PROFILE_CACHE_BASE) break;
      answers.delete(pubkey);
    }
    return page;
  }
  /** Takes the recent answers this authority gave for `pubkeys`: each one's
   * head, or undefined for none. A taken answer is not given again; with
   * `keep`, they stay until {@link take} once they are relied on. */
  function verifiedHeads(
    pubkeys: readonly string[],
    current: VerifiedProfileAuthority,
    keep = false,
  ): ReadonlyMap<string, RelayEvent | undefined> {
    const taken = new Map<string, RelayEvent | undefined>();
    for (const pubkey of pubkeys) {
      const answer = answers.get(pubkey);
      if (!answer) continue;
      if (!keep) answers.delete(pubkey);
      if (
        answer.authority === current &&
        now() - answer.at < PROFILE_SEARCH_HEADS_MS
      )
        taken.set(pubkey, answer.head);
    }
    return taken;
  }
  /** When the answer held for `pubkey` was given. */
  function answeredAt(pubkey: string) {
    return answers.get(pubkey)?.at;
  }
  /** Takes the kept answers in `used` that no newer search replaced. */
  function take(used: ReadonlyMap<string, RelayEvent | undefined>) {
    for (const [pubkey, head] of used)
      if (answers.has(pubkey) && answers.get(pubkey)?.head === head)
        answers.delete(pubkey);
  }
  /** Whether a search answered for `pubkey` under `current`, within
   * {@link PROFILE_SEARCH_HEADS_MS}, and {@link verifiedHeads} has not taken it.
   * That answer is newer evidence than any earlier lookup. */
  function answered(pubkey: string, current: VerifiedProfileAuthority) {
    const answer = answers.get(pubkey);
    return (
      !!answer &&
      answer.authority === current &&
      now() - answer.at < PROFILE_SEARCH_HEADS_MS
    );
  }
  async function searchProfiles(
    query: string,
    { limit, page, signal, priority = "foreground" }: ProfileSearchOptions,
    reader: RelayReader = fallback,
  ): Promise<readonly RelayEvent[]> {
    const text = query.trim();
    if (
      !text ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > PROFILE_SEARCH_MAX ||
      (page !== undefined &&
        (!Number.isSafeInteger(page) ||
          page < 1 ||
          page > PROFILE_SEARCH_PAGES))
    )
      throw new Error("Invalid profile search.");
    if (
      reader.searchProfiles &&
      [...text].length <= PROFILE_SEARCH_QUERY_MAX &&
      now() >= fallbackUntil
    ) {
      try {
        const events = await reader.searchProfiles(text, limit, page ?? 1, {
          signal,
          priority,
          fresh: true,
        });
        // A person with no kind:0 is found by their verified head alone.
        const named = new Set(
          events.flatMap((event) => (event.kind === 0 ? [event.pubkey] : [])),
        );
        const unnamed = new Set(
          [...keep(events)].flatMap(([pubkey, head]) =>
            head && !named.has(pubkey) ? [head] : [],
          ),
        );
        return events.filter((event) => event.kind === 0 || unnamed.has(event));
      } catch (error) {
        if (
          !(error instanceof ReadError) ||
          (error.status !== 404 && error.status !== 405)
        )
          throw error;
        fallbackUntil = now() + PROFILE_SEARCH_RETRY_MS;
      }
    }
    const events = await reader.read(
      [
        {
          kinds: [0],
          search: text,
          search_mode: "prefix",
          limit,
          ...(page === undefined ? {} : { page }),
        },
      ],
      { signal, priority, fresh: true },
    );
    return events.filter((event) => event.kind === 0);
  }
  /** A username link needs exactly one current verified holder. The broad
   * kind:0 fallback cannot find everyone by their verified username. */
  async function uniqueVerifiedUsername(
    username: string,
    signal: AbortSignal,
    isArchived: (pubkey: string) => boolean = () => false,
    directory?: ProfileDirectory,
  ) {
    const current = authority();
    if (!current?.searchable || !fallback.searchProfiles)
      throw new Error("Verified profile search is unavailable.");
    // Large kind:0 profiles can overflow the reader's byte budget. Split
    // the 100-person lookup across four pages and count people, not events.
    const limit = 25;
    const seen = new Set<string>();
    const revision = directory?.queries.verifiedRevision?.() ?? 0;
    const matches: [string, RelayEvent][] = [];
    for (let page = 1; page <= PROFILE_SEARCH_MAX / limit; page++) {
      const events = await fallback.searchProfiles(username, limit, page, {
        signal,
        priority: "foreground",
        fresh: true,
      });
      signal.throwIfAborted();
      if (authority() !== current)
        throw new Error("The verified profile authority changed.");
      const people = heads(events, current);
      if (people.size > limit) return;
      for (const [pubkey, head] of people) {
        // Overlapping pages may have skipped another holder.
        if (seen.has(pubkey))
          throw new Error("Profile search results changed between pages.");
        seen.add(pubkey);
        if (
          !head ||
          verifiedProfile(head, current, true)?.username !== username
        )
          continue;
        matches.push([pubkey, head]);
      }
      if (people.size < limit || pastExactNames(username, events, people)) {
        // Use one archive snapshot for all pages, even if it changed mid-read.
        const active = matches.filter(([key]) => !isArchived(key));
        if (active.length !== 1 || !active[0]) return;
        const [pubkey, match] = active[0];
        // Recheck after the last page. A live rename or revocation can
        // supersede the search result even before the directory publishes.
        const held = directory?.verifiedHead(pubkey);
        if (!held && directory?.queries.verifiedSince?.(pubkey, revision))
          throw new Error("The verified profile changed during search.");
        const latest = newer(held, match);
        return verifiedProfile(latest, current, true)?.username === username
          ? pubkey
          : undefined;
      }
    }
  }
  return Object.assign(searchProfiles, {
    uniqueVerifiedUsername,
    verifiedHeads,
    take,
    answered,
    answeredAt,
  });
}
export type ProfileSearch = ReturnType<typeof createProfileSearch>;

/** The people a {@link createProfileSearch} page found, by pubkey: each
 * kind:0 profile, and for a person found only by a verified head that
 * `authority` signed, the nameless profile an empty kind:0 gives. Their
 * verified name comes from that head, which the search keeps for
 * `useVerifiedNames`. Any other event names nobody. */
export function searchedProfiles(
  events: readonly RelayEvent[],
  authority: VerifiedProfileAuthority | undefined,
): Map<string, Profile> {
  const profiles = foldProfiles(events);
  if (!authority) return profiles;
  for (const event of events) {
    const subject = verifiedProfileSubject(event, authority);
    if (subject && !profiles.has(subject))
      profiles.set(
        subject,
        Object.freeze({ name: subject.slice(0, 10), nameIsFallback: true }),
      );
  }
  return profiles;
}
