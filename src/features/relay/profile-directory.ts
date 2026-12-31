import { createVerifiedProfileDirectory } from "./verified-profile-directory";
import {
  namePreference,
  subscribeNamePreference,
  verifiedLabel,
  type NamePreference,
} from "../profiles/name-preference";
import type {
  VerifiedProfile,
  VerifiedProfileAuthority,
  VerifiedProfileFilter,
  VerifiedProfileResume,
  VerifiedProfileSink,
} from "./verified-profile";
import { retryRead } from "./read-retry";
import { attestedOwner } from "../agents/owner-attestation";
import { hasEventProof } from "./events";
import type { Outbox } from "./outbox";
import {
  ByteLru,
  PROFILE_CACHE_BASE,
  PROFILE_CACHE_MAX,
  PROFILE_ENTRY_BYTES,
} from "./budget";
import type { Profile } from "./contracts";
import type { EventData, ReadFilter, RelayEvent } from "./events";
import { newer } from "./events";
import { foldProfile } from "./profiles";
import type { Priority, RelayReader } from "./reader";
import { archivedSet, type IdentityArchives } from "./identity-archives";
import { isStableArray } from "../../shared/freeze-array";

/** Shared profile reads for any feature, independent of channel history. */
export interface ProfileQueries {
  snapshot(): ReadonlyMap<string, Profile>;
  /** A scoped subscriber keeps its displayed identities ahead of unrelated
   * cache entries while mounted. Count and byte limits still apply. */
  subscribe(listener: () => void, ids?: readonly string[]): () => void;
  /** Fetch missing profiles; optional enrichment can yield to conversation reads.
   * A view that shows these people's statuses reads them beside the profiles.
   * `live` marks a want that a live-delivered event raised: the first read of
   * what is missing waits a random 0 to 2 s, and every such want in that wait
   * shares one read, so a fleet that receives one event together does not
   * query together. Any other ensure for a waiting identity reads at once. */
  ensure(
    ids: readonly string[],
    priority?: Priority,
    options?: { withStatuses?: boolean; live?: boolean },
  ): Promise<void>;
  /** The winning signed kind 0 retained for one identity, for provenance checks. */
  event?(pubkey: string): RelayEvent | undefined;
  /** Identities a completed read found no profile for, until one arrives. */
  unnamed?(): ReadonlySet<string>;
  /** Whether a completed read on this connection found no kind 0 for the
   * identity. Unlike `unnamed`, true even when a verified profile names it. */
  absent?(pubkey: string): boolean;
  /** Cryptographically verified owner of the retained signed profile head. */
  owner?(pubkey: string): string | undefined;
  /** Moves each time a full cache clear or dispose drops every loaded profile.
   * A channel access change keeps profiles, so it does not move this. A view
   * that ensured the identities it shows must ensure them again: the clear
   * notifies after it removes content, so only names still on screen are
   * reread. */
  generation?(): number;
  /** Room for `members` more profiles while a view of that many people is
   * open, within the hard limit. Growth is immediate. After a release, the
   * next task cancels the departing view's background reads; 30 seconds
   * later, the limit returns to the largest remaining reservation and evicts
   * the least recently used profiles past it. */
  reserve?(members: number): () => void;
  /** The base plus the room open views reserved; one ensure may ask for at
   * most this many. A released view's hold keeps more profiles cached but
   * does not count here, so reads sized by it do not evict the held names. */
  limit?(): number;
  /** Moves when the budget drops published kind-0 profiles or a shrink
   * cancels background reads. A response that never fit does not signal a
   * loss: rereading it immediately would not create room. */
  evictions?(): number;
  /** Counts background batches cancelled when a reservation shrinks. Lets
   * readers distinguish an interrupted read from cache churn after a reply. */
  cancelledReads?(): number;
  /** The community's current verified-profile authority, or undefined while
   * it advertises none. Subscribers are notified when it changes. */
  verifiedAuthority?(): VerifiedProfileAuthority | undefined;
  /** Identities whose current verified-profile read completed, including an
   * absent head. Published with the profile snapshot; cached heads alone do
   * not establish that aliases are complete. */
  verifiedChecked?(): ReadonlySet<string>;
  /** Published alias evidence for a current discovery. Undefined means pending. */
  verifiedEvidence?():
    | {
        authority: VerifiedProfileAuthority | undefined;
        checked: ReadonlySet<string>;
      }
    | undefined;
  /** Whether the published shared snapshot holds a head for `pubkey`. Its
   * profile's `verified`, present or not, then outranks a search's answer:
   * a newer inactive or malformed head revokes an older name. */
  verifiedHeld?(pubkey: string): boolean;
  /** Moves with published authority/head evidence, including a first inactive
   * head that leaves profiles unchanged. Checked/cached status alone does not
   * move it; subscribers still receive those profile status updates. */
  verifiedRevision?(): number;
  /** Whether a `verifiedRevision()` after `revision` accepted a head for
   * `pubkey`, even one the cache evicted before publishing it. Past what it
   * remembers it answers yes, never no for a head it accepted. */
  verifiedSince?(pubkey: string, revision: number): boolean;
}

/** Authors per profile read, the reader's largest page. A page that fills it
 * may have left out authors who do have a profile. */
const PROFILE_PAGE = 500;
const PUBKEY = /^[0-9a-f]{64}$/;
/** The distinct asked-for identities that can have a profile. The relay
 * refuses a whole read for one author it cannot parse, which would leave every
 * other name on that page unread. */
const profileIds = (ids: readonly string[]) =>
  [...new Set(ids)].filter((id) => typeof id === "string" && PUBKEY.test(id));
/** The longest a live-delivered want waits before its first read. */
export const LIVE_READ_JITTER_MS = 2000;
/** How long a released reservation holds the limit up. */
const RELEASE_HOLD_MS = 30_000;

// Hidden characters must not defeat verified-name qualification. Strip them
// before trimming so e.g. "Alice \u200b" still matches "Alice". Display text stays intact.
const collisionName = (name: string) =>
  name.replace(/\p{Default_Ignorable_Code_Point}/gu, "").trim();
const emptySet: ReadonlySet<string> = new Set();

function sameVerified(
  a: VerifiedProfile | undefined,
  b: VerifiedProfile | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.displayName === b.displayName &&
    a.username === b.username &&
    a.fullName === b.fullName &&
    a.issuerLabel === b.issuerLabel &&
    a.verifiedAt === b.verifiedAt &&
    a.signedAt === b.signedAt &&
    a.headId === b.headId &&
    a.status === b.status &&
    a.multipleIssuers === b.multipleIssuers
  );
}

function sameProfile(a: Profile, b: Profile): boolean {
  return (
    a === b ||
    (a.name === b.name &&
      a.nameIsFallback === b.nameIsFallback &&
      a.username === b.username &&
      a.picture === b.picture &&
      a.about === b.about &&
      a.nip05 === b.nip05 &&
      a.tz === b.tz &&
      a.isAgent === b.isAgent &&
      a.ownerPubkey === b.ownerPubkey &&
      sameVerified(a.verified, b.verified))
  );
}

function adjustCount(map: Map<string, number>, key: string, delta: 1 | -1) {
  const prev = map.get(key) ?? 0;
  const next = prev + delta;
  if (next > 0) map.set(key, next);
  else map.delete(key);
  return { prev, next };
}

function addIndex(map: Map<string, Set<string>>, key: string, id: string) {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(id);
}

function removeIndex(map: Map<string, Set<string>>, key: string, id: string) {
  const set = map.get(key);
  if (!set) return;
  set.delete(id);
  if (!set.size) map.delete(key);
}

type DirectoryEntry = {
  base: Profile | undefined;
  verified: VerifiedProfile | undefined;
  unqualified: Profile;
  collisionName: string;
  verifiedUsername: string | undefined;
  archived: boolean;
};

/** One bounded source of signed profile events. Display values are derived from it. */
export function createProfileDirectory(
  reader: RelayReader,
  local?: Pick<Outbox, "snapshot" | "subscribe">,
  notify = (listener: () => void) => listener(),
  verification?: {
    authority?: VerifiedProfileAuthority | undefined;
    refresh?:
      | ((signal: AbortSignal) => Promise<VerifiedProfileAuthority | null>)
      | undefined;
    subscribe(
      filters: readonly VerifiedProfileFilter[],
      sink: VerifiedProfileSink,
    ): (() => VerifiedProfileResume | undefined) | undefined;
  },
  archives?: Pick<IdentityArchives, "snapshot" | "subscribe" | "ensure">,
  statuses?: {
    prefetch(
      authors: readonly string[],
    ):
      | { filter: ReadFilter; settle(events?: readonly RelayEvent[]): void }
      | undefined;
  },
) {
  let limit = PROFILE_CACHE_BASE;
  // DM partners, then members of private Solo chats: eviction takes them last,
  // so a large roster cannot turn a DM label back into a key or make a shared
  // chat look private. Bounded to half the base entry count.
  let kept: ReadonlySet<string> = new Set();
  // Scoped views share identity holds; leaving one must not release another's.
  const observed = new Map<string, number>();
  // Dirty base keys and evicted relay keys accumulated since the last fold.
  const dirtyBase = new Set<string>();
  const evictedEvents = new Set<string>();
  const events = new ByteLru<RelayEvent>(
    limit,
    limit * PROFILE_ENTRY_BYTES,
    (id) => observed.has(id) || kept.has(id),
    undefined,
    (id) => {
      evictedEvents.add(id);
      dirtyBase.add(id);
    },
  );
  // One entry per open view; the largest sets the limit.
  const reservations = new Set<{ members: number }>();
  let shrinking: ReturnType<typeof setTimeout> | undefined;
  // A released view's room holds the limit up for a while, so a reader who
  // switches back finds the names it showed instead of reading them again.
  let held = 0;
  let holding: ReturnType<typeof setTimeout> | undefined;
  // The limit open views alone set; a drop means a view left.
  let opened = PROFILE_CACHE_BASE;
  const owners = new WeakMap<RelayEvent, string>();
  type Batch = {
    work: Promise<void>;
    authors: string[];
    priority: Priority;
    reading: boolean;
    refresh: boolean;
    cancel: AbortController;
    // The release count when it was asked for; a shrink cancels a background
    // read once a release follows.
    readonly releases: number;
  };
  const pending = new Map<string, Batch>();
  // The batch each read attempt's signal belongs to, so the session's accept
  // of that read's answer can be told apart from live traffic.
  const attempts = new WeakMap<AbortSignal, Batch>();
  // Count cache losses consumers could have seen, not every internal eviction.
  let evictions = 0;
  // Background reads a shrink cancelled; counted with evictions.
  let cancelled = 0;
  // Reservations released so far.
  let releases = 0;
  // Whether a shrink cancels this read: a background read, not a reconnect
  // refresh, asked for before the latest release.
  function shrinkCancels(batch: Batch) {
    return (
      batch.priority === "background" &&
      !batch.refresh &&
      batch.releases !== releases
    );
  }
  const listeners = new Set<() => void>();
  let snapshot: ReadonlyMap<string, Profile> = new Map();
  let publishedVerifiedHeads = new Set<string>();
  let publishedVerifiedChecked: ReadonlySet<string> = emptySet;
  // Replaced, never mutated, so stores can compare it like `snapshot`.
  let unnamed: ReadonlySet<string> = new Set();
  // Absences this connection has read. Background enrichment does not
  // reread them: the live profiles route delivers a later kind 0. Scheduling
  // state only; `unnamed` is what consumers see, and it survives reconnect.
  const absent = new Set<string>();
  // A verified name can cover a missing kind 0. If both the name and the
  // unnamed marker were evicted, read again.
  const knownAbsent = (id: string) =>
    absent.has(id) && (unnamed.has(id) || snapshot.has(id));
  // Winning kind-0 base profiles by pubkey; its key set is the loaded set.
  // A verified-only overlay must not satisfy ensure.
  const baseProfiles = new Map<string, Profile>();
  let localKind0 = new Map<string, EventData>();
  let baseCleared = true;
  let fullRebuild = true;
  let lastArchivedList: readonly string[] | undefined;
  let lastArchivedSet: ReadonlySet<string> = emptySet;
  // Incremental directory projection and namesake collision indexes.
  const entries = new Map<string, DirectoryEntry>();
  const verifiedNames = new Map<string, number>();
  const verifiedUsernames = new Map<string, number>();
  const activeNames = new Map<string, number>();
  const activeUsernames = new Map<string, number>();
  let verifiedNameCollisions = 0;
  let verifiedUsernameCollisions = 0;
  const byCollisionName = new Map<string, Set<string>>();
  const byVerifiedUsername = new Map<string, Set<string>>();
  let controller = new AbortController();
  let closed = false;
  // Offline, a collision waits: a read started now could fail and stick.
  let online = true;
  // A collision whose archive read was skipped offline, run on reconnect.
  let waiting = false;
  let generation = 0;
  // Verified heads arrive one relay frame at a time, and each publish replaces
  // the snapshot and wakes subscribers. Coalesce them to one publish per
  // macrotask so socket frames, input and paint run between publishes instead
  // of behind a burst.
  let verifiedFlush: ReturnType<typeof setTimeout> | undefined;
  let verifiedReplaySettled = false;
  let verifiedRevision = 0;
  // The revision that published each subject's latest accepted head, oldest
  // first, so a search can tell a head the cache has already dropped.
  const acceptedAt = new Map<string, number>();
  let forgottenAt = 0;
  const verified =
    verification &&
    createVerifiedProfileDirectory(
      verification.authority,
      verification.subscribe,
      (replaySettled = false) => {
        verifiedReplaySettled ||= replaySettled;
        verifiedFlush ??= setTimeout(flushVerified);
      },
      verification.refresh,
      (id) => observed.has(id),
      (id) => kept.has(id),
    );
  function flushVerified() {
    clearTimeout(verifiedFlush);
    verifiedFlush = undefined;
    if (!closed) publish();
  }
  // A background read of many pages publishes once, when its pages settle:
  // every publish replaces the snapshot and wakes every listener, and an open
  // mention menu re-ranks its whole roster on each one. The session accepts
  // each page before the read returns it, with that read's signal. Live
  // traffic has no read signal and publishes at once.
  let folded = false;
  function flush() {
    if (folded && !closed) publish(true);
  }
  function accept(incoming: readonly RelayEvent[], read?: AbortSignal) {
    take(incoming, !!read && attempts.get(read)?.priority === "background");
  }
  function take(incoming: readonly RelayEvent[], fold: boolean) {
    if (closed) return;
    let changed = false;
    const attested: Promise<boolean>[] = [];
    for (const event of incoming) {
      if (event.kind !== 0) continue;
      const previous = events.peek(event.pubkey);
      if (newer(previous, event) === previous) continue;
      events.set(event.pubkey, event);
      dirtyBase.add(event.pubkey);
      absent.delete(event.pubkey);
      if (hasEventProof(event))
        attested.push(
          attestedOwner(event).then((owner) => {
            if (closed || events.peek(event.pubkey) !== event || !owner)
              return false;
            owners.set(event, owner);
            return true;
          }),
        );
      changed = true;
    }
    if (changed && fold) folded = true;
    else if (changed) publish(true);
    // One notification per batch: every publish wakes every listener, and
    // listeners refold every cached channel.
    if (attested.length)
      void Promise.all(attested).then((settled) => {
        if (!closed && settled.some(Boolean)) publish(true);
      });
  }
  // Read when first needed and on change, so publishing an empty or closing
  // directory never reads storage.
  let preference: NamePreference | undefined;
  let publishedAuthority: VerifiedProfileAuthority | undefined;
  let publishedRevision = 0;
  let publishedDiscoveryReady = !verified;
  /** Notifies on display changes, on winning-event changes for `event()`
   * readers, and on verified-authority and head changes for
   * `verifiedAuthority()`, `verifiedHeld()` and `verifiedRevision()`. */
  function publish(headChanged = false) {
    // After the snapshot is out: the read's synchronous `loading` may reenter.
    const collision = fold(headChanged);
    waiting = collision && !online;
    if (collision && online && archives?.snapshot().status === "idle")
      void archives.ensure();
  }
  function computeBaseProfile(id: string): Profile | undefined {
    const relayEvent = events.peek(id);
    const localEvent = localKind0.get(id);
    const winning =
      relayEvent && localEvent
        ? newer(relayEvent, localEvent)
        : (relayEvent ?? localEvent);
    return winning ? foldProfile(winning) : undefined;
  }
  function adjustEntryCounts(
    id: string,
    entry: DirectoryEntry,
    delta: 1 | -1,
    affectedNames?: Set<string>,
    affectedUsernames?: Set<string>,
  ) {
    if (delta > 0) addIndex(byCollisionName, entry.collisionName, id);
    else removeIndex(byCollisionName, entry.collisionName, id);
    if (!entry.verified) return;
    const vn = adjustCount(verifiedNames, entry.collisionName, delta);
    if (vn.prev > 1 !== vn.next > 1) verifiedNameCollisions += delta;
    if (
      affectedNames &&
      (vn.prev > 1 !== vn.next > 1 || vn.prev > 0 !== vn.next > 0)
    )
      affectedNames.add(entry.collisionName);
    if (!entry.archived) {
      const an = adjustCount(activeNames, entry.collisionName, delta);
      if (affectedNames && an.prev > 1 !== an.next > 1)
        affectedNames.add(entry.collisionName);
    }
    if (entry.verifiedUsername !== undefined) {
      if (delta > 0) addIndex(byVerifiedUsername, entry.verifiedUsername, id);
      else removeIndex(byVerifiedUsername, entry.verifiedUsername, id);
      const vu = adjustCount(verifiedUsernames, entry.verifiedUsername, delta);
      if (vu.prev > 1 !== vu.next > 1) verifiedUsernameCollisions += delta;
      if (affectedUsernames && vu.prev > 1 !== vu.next > 1)
        affectedUsernames.add(entry.verifiedUsername);
      if (!entry.archived) {
        const au = adjustCount(activeUsernames, entry.verifiedUsername, delta);
        if (affectedUsernames && au.prev > 1 !== au.next > 1)
          affectedUsernames.add(entry.verifiedUsername);
      }
    }
  }
  function updateEntry(
    id: string,
    base: Profile | undefined,
    verifiedProfile: VerifiedProfile | undefined,
    archived: boolean,
    affectedNames?: Set<string>,
    affectedUsernames?: Set<string>,
  ) {
    const old = entries.get(id);
    if (!base && !verifiedProfile) {
      if (old) {
        adjustEntryCounts(id, old, -1, affectedNames, affectedUsernames);
        entries.delete(id);
      }
      return;
    }
    let unqualified: Profile;
    let cName: string;
    let vUsername: string | undefined;
    if (verifiedProfile) {
      preference ??= namePreference();
      const label = verifiedLabel(verifiedProfile, preference);
      cName = collisionName(label);
      vUsername = verifiedProfile.username;
      if (
        old &&
        old.base === base &&
        old.verified === verifiedProfile &&
        old.unqualified.name === label
      ) {
        unqualified = old.unqualified;
      } else {
        const { nameIsFallback: _fallback, ...rest } = base ?? {};
        unqualified = Object.freeze({
          ...rest,
          name: label,
          username: verifiedProfile.username,
          verified: verifiedProfile,
        });
      }
    } else {
      unqualified = base as Profile;
      cName = collisionName(unqualified.name);
      vUsername = undefined;
    }
    const nextEntry: DirectoryEntry = {
      base,
      verified: verifiedProfile,
      unqualified,
      collisionName: cName,
      verifiedUsername: vUsername,
      archived,
    };
    if (old) {
      const sameKeys =
        !!old.verified === !!nextEntry.verified &&
        old.collisionName === nextEntry.collisionName &&
        old.verifiedUsername === nextEntry.verifiedUsername &&
        old.archived === nextEntry.archived;
      if (!sameKeys) {
        adjustEntryCounts(id, old, -1, affectedNames, affectedUsernames);
        adjustEntryCounts(id, nextEntry, 1, affectedNames, affectedUsernames);
      }
    } else {
      adjustEntryCounts(id, nextEntry, 1, affectedNames, affectedUsernames);
    }
    entries.set(id, nextEntry);
  }
  function qualify(id: string, entry: DirectoryEntry): Profile {
    // Qualify all namesakes in the shared directory, including self-declared
    // names that imitate a verified name. Only an active verified profile
    // discounts archived namesakes; an archived identity keeps its suffix.
    const duplicate = entry.verified
      ? ((entry.archived ? verifiedNames : activeNames).get(
          entry.collisionName,
        ) ?? 0) > 1 ||
        (entry.verifiedUsername !== undefined &&
          ((entry.archived ? verifiedUsernames : activeUsernames).get(
            entry.verifiedUsername,
          ) ?? 0) > 1)
      : (verifiedNames.get(entry.collisionName) ?? 0) > 0;
    return duplicate
      ? Object.freeze({
          ...entry.unqualified,
          name: `${entry.unqualified.name} (${id.slice(0, 10)})`,
        })
      : entry.unqualified;
  }
  /** Publishes the snapshot; true when a verified collision wants archives. */
  function fold(headChanged = false): boolean {
    folded = false;
    const replaySettled = verifiedReplaySettled;
    verifiedReplaySettled = false;
    const authority = verified?.authority();
    const discoveryReady = verified?.discoveryReady() ?? true;
    const checked = verified?.checked() ?? emptySet;
    const checkedChanged =
      checked !== publishedVerifiedChecked &&
      (checked.size !== publishedVerifiedChecked.size ||
        [...checked].some((key) => !publishedVerifiedChecked.has(key)));
    const dirtyVerified = verified ? verified.takeDirty() : undefined;
    const rebuildAll = fullRebuild || baseCleared || dirtyVerified === null;
    fullRebuild = false;
    let headsChanged = false;
    if (dirtyVerified === null) {
      const nextHeld = new Set(verified?.heldSubjects() ?? []);
      headsChanged =
        nextHeld.size !== publishedVerifiedHeads.size ||
        [...nextHeld].some((pubkey) => !publishedVerifiedHeads.has(pubkey));
      publishedVerifiedHeads = nextHeld;
    } else if (dirtyVerified?.size) {
      for (const subject of dirtyVerified) {
        const nowHeld = !!verified?.holds(subject);
        const wasHeld = publishedVerifiedHeads.has(subject);
        if (nowHeld !== wasHeld) {
          headsChanged = true;
          if (nowHeld) publishedVerifiedHeads.add(subject);
          else publishedVerifiedHeads.delete(subject);
        }
      }
    }
    const accepted = verified?.takeAccepted() ?? [];
    // Search retries follow evidence, not failure-only sync notifications or
    // checked/cached status changes. Those still publish their profile state.
    if (accepted.length || headsChanged || publishedAuthority !== authority)
      verifiedRevision++;
    for (const subject of accepted) {
      acceptedAt.delete(subject);
      acceptedAt.set(subject, verifiedRevision);
    }
    for (const [subject, revision] of acceptedAt) {
      if (acceptedAt.size <= PROFILE_CACHE_MAX) break;
      acceptedAt.delete(subject);
      forgottenAt = revision;
    }
    // Sync non-failed local kind-0 outbox events (typically 0 or 1 item).
    const nextLocal = new Map<string, EventData>();
    const localItems = (closed ? undefined : local)?.snapshot();
    if (localItems) {
      for (const item of localItems) {
        if (item.event.kind !== 0 || item.delivery === "failed") continue;
        nextLocal.set(
          item.event.pubkey,
          newer(nextLocal.get(item.event.pubkey), item.event),
        );
      }
    }
    if (!baseCleared) {
      for (const [id, ev] of localKind0)
        if (nextLocal.get(id) !== ev) dirtyBase.add(id);
      for (const [id, ev] of nextLocal)
        if (localKind0.get(id) !== ev) dirtyBase.add(id);
    }
    localKind0 = nextLocal;
    let lostProfiles = 0;
    if (baseCleared) {
      baseCleared = false;
      baseProfiles.clear();
      dirtyBase.clear();
      evictedEvents.clear();
      for (const id of events.keys()) {
        const profile = computeBaseProfile(id);
        if (profile) baseProfiles.set(id, profile);
      }
      for (const id of localKind0.keys()) {
        if (baseProfiles.has(id)) continue;
        const profile = computeBaseProfile(id);
        if (profile) baseProfiles.set(id, profile);
      }
    } else if (dirtyBase.size || evictedEvents.size) {
      for (const id of dirtyBase) {
        const hadBase = baseProfiles.has(id);
        const profile = computeBaseProfile(id);
        if (profile) baseProfiles.set(id, profile);
        else {
          baseProfiles.delete(id);
          if (hadBase && evictedEvents.has(id)) lostProfiles++;
        }
      }
      evictions += lostProfiles;
      evictedEvents.clear();
    }
    const currentArchivedList = archives?.snapshot().archived;
    const dirtyArchived: string[] = [];
    if (
      currentArchivedList !== lastArchivedList ||
      (currentArchivedList && !isStableArray(currentArchivedList))
    ) {
      const nextArchivedSet = currentArchivedList?.length
        ? archivedSet(currentArchivedList)
        : emptySet;
      if (!rebuildAll) {
        for (const id of lastArchivedSet)
          if (!nextArchivedSet.has(id) && entries.has(id))
            dirtyArchived.push(id);
        for (const id of nextArchivedSet)
          if (!lastArchivedSet.has(id) && entries.has(id))
            dirtyArchived.push(id);
      }
      lastArchivedList = currentArchivedList;
      lastArchivedSet = nextArchivedSet;
    }
    let snapshotChanged = false;
    if (rebuildAll) {
      entries.clear();
      verifiedNames.clear();
      verifiedUsernames.clear();
      activeNames.clear();
      activeUsernames.clear();
      byCollisionName.clear();
      byVerifiedUsername.clear();
      verifiedNameCollisions = 0;
      verifiedUsernameCollisions = 0;
      dirtyBase.clear();
      const allIds = new Set<string>(baseProfiles.keys());
      for (const id of verified?.heldSubjects() ?? []) allIds.add(id);
      for (const id of allIds) {
        updateEntry(
          id,
          baseProfiles.get(id),
          verified?.profile(id),
          lastArchivedSet.has(id),
        );
      }
      const next = new Map<string, Profile>();
      let anyDiff = entries.size !== snapshot.size;
      for (const [id, entry] of entries) {
        const old = snapshot.get(id);
        const candidate = qualify(id, entry);
        const nextPublished =
          old && sameProfile(old, candidate) ? old : candidate;
        if (nextPublished !== old) anyDiff = true;
        next.set(id, nextPublished);
      }
      if (anyDiff) {
        snapshotChanged = true;
        snapshot = next;
        if (unnamed.size && [...unnamed].some((id) => next.has(id)))
          unnamed = new Set([...unnamed].filter((id) => !next.has(id)));
      }
    } else {
      const dirtyEntries = new Set<string>(dirtyBase);
      dirtyBase.clear();
      if (dirtyVerified) for (const id of dirtyVerified) dirtyEntries.add(id);
      for (const id of dirtyArchived) dirtyEntries.add(id);
      if (dirtyEntries.size) {
        const affectedNames = new Set<string>();
        const affectedUsernames = new Set<string>();
        for (const id of dirtyEntries) {
          updateEntry(
            id,
            baseProfiles.get(id),
            verified?.profile(id),
            lastArchivedSet.has(id),
            affectedNames,
            affectedUsernames,
          );
        }
        const recomputeIds = new Set<string>(dirtyEntries);
        for (const name of affectedNames) {
          const peers = byCollisionName.get(name);
          if (peers) for (const peer of peers) recomputeIds.add(peer);
        }
        for (const uname of affectedUsernames) {
          const peers = byVerifiedUsername.get(uname);
          if (peers) for (const peer of peers) recomputeIds.add(peer);
        }
        const snapshotUpdates = new Map<string, Profile | undefined>();
        for (const id of recomputeIds) {
          const entry = entries.get(id);
          const old = snapshot.get(id);
          if (!entry) {
            if (old !== undefined) snapshotUpdates.set(id, undefined);
          } else {
            const candidate = qualify(id, entry);
            const nextPublished =
              old && sameProfile(old, candidate) ? old : candidate;
            if (nextPublished !== old) snapshotUpdates.set(id, nextPublished);
          }
        }
        if (snapshotUpdates.size) {
          snapshotChanged = true;
          const next = new Map(snapshot);
          for (const [id, profile] of snapshotUpdates) {
            if (profile) next.set(id, profile);
            else next.delete(id);
          }
          snapshot = next;
          if (unnamed.size) {
            let prune = false;
            if (unnamed.size <= snapshotUpdates.size) {
              for (const id of unnamed)
                if (next.has(id)) {
                  prune = true;
                  break;
                }
            } else {
              for (const id of snapshotUpdates.keys())
                if (next.has(id) && unnamed.has(id)) {
                  prune = true;
                  break;
                }
            }
            if (prune)
              unnamed = new Set([...unnamed].filter((id) => !next.has(id)));
          }
        }
      }
    }
    // Only a verified collision needs the lazy archive read; it refolds on arrival.
    const collision =
      verifiedNameCollisions > 0 || verifiedUsernameCollisions > 0;
    if (
      !snapshotChanged &&
      !headChanged &&
      !lostProfiles &&
      !replaySettled &&
      !headsChanged &&
      !checkedChanged &&
      publishedDiscoveryReady === discoveryReady &&
      publishedAuthority === authority &&
      publishedRevision === verifiedRevision
    )
      return collision;
    if (checkedChanged) publishedVerifiedChecked = checked;
    publishedAuthority = authority;
    publishedDiscoveryReady = discoveryReady;
    publishedRevision = verifiedRevision;
    for (const listener of listeners) notify(listener);
    return collision;
  }
  /** A completed read that returned no kind 0 is evidence too: the identity is known unnamed. */
  function missed(
    ids: readonly string[],
    returned: ReadonlySet<string>,
    fold = false,
  ) {
    // The cache may already have evicted a returned kind 0; it is not absent.
    // A folded page is accepted but not yet published.
    for (const id of ids)
      if (!baseProfiles.has(id) && !events.peek(id) && !returned.has(id)) {
        // Re-adding moves a reconfirmed absence to the end of the trim order.
        absent.delete(id);
        absent.add(id);
      }
    for (const id of absent) {
      if (absent.size <= 1024) break;
      absent.delete(id);
    }
    const fresh = ids.filter(
      (id) =>
        !snapshot.has(id) &&
        !events.peek(id) &&
        !unnamed.has(id) &&
        !returned.has(id),
    );
    if (!fresh.length) return;
    unnamed = new Set([...unnamed, ...fresh].slice(-limit));
    if (fold) folded = true;
    else for (const listener of listeners) notify(listener);
  }
  /** Identities live events want, waiting out one shared random delay. */
  let liveWait:
    | {
        ids: Set<string>;
        statusIds: Set<string>;
        // Claims on their statuses, so a row mounting meanwhile does not read.
        claims: { settle(): void }[];
        timer: ReturnType<typeof setTimeout>;
        done: Promise<void>;
        resolve(): void;
        reject(reason: unknown): void;
      }
    | undefined;
  /** Ends the wait and reads every queued identity within the current budget. */
  function startLive() {
    const wait = liveWait;
    if (!wait) return;
    liveWait = undefined;
    clearTimeout(wait.timer);
    for (const claim of wait.claims) claim.settle();
    const ids = [...wait.ids];
    const budget = limit;
    const reads: Promise<void>[] = [];
    for (let offset = 0; offset < ids.length; offset += budget)
      reads.push(
        ensure(
          ids.slice(offset, offset + budget),
          "background",
          false,
          wait.statusIds,
          false,
        ),
      );
    Promise.all(reads).then(() => wait.resolve(), wait.reject);
  }
  function cancelLive() {
    const wait = liveWait;
    if (!wait) return;
    liveWait = undefined;
    clearTimeout(wait.timer);
    for (const claim of wait.claims) claim.settle();
    wait.reject(new DOMException("Session closed", "AbortError"));
  }
  async function ensureLive(ids: readonly string[], withStatuses: boolean) {
    if (closed) throw new DOMException("Session closed", "AbortError");
    const unique = profileIds(ids);
    if (unique.length > limit)
      throw new Error("Profile request exceeds the directory budget");
    const claim = withStatuses ? statuses?.prefetch(unique) : undefined;
    const wanted = unique.some(
      (id) =>
        !pending.has(id) &&
        !baseProfiles.has(id) &&
        !events.peek(id) &&
        !knownAbsent(id),
    );
    // Nothing would be read: join what is pending and mark the hits used.
    if (!wanted && !claim)
      return ensure(unique, "background", false, withStatuses, false);
    const queued = liveWait?.ids;
    if (
      queued &&
      queued.size + unique.filter((id) => !queued.has(id)).length > limit
    )
      startLive();
    if (!liveWait) {
      let resolve!: () => void;
      let reject!: (reason: unknown) => void;
      const done = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      liveWait = {
        ids: new Set(),
        statusIds: new Set(),
        claims: [],
        timer: setTimeout(startLive, Math.random() * LIVE_READ_JITTER_MS),
        done,
        resolve,
        reject,
      };
    }
    const wait = liveWait;
    for (const id of unique) wait.ids.add(id);
    if (claim) {
      for (const id of claim.filter.authors ?? []) wait.statusIds.add(id);
      wait.claims.push(claim);
    }
    return wait.done;
  }
  async function ensure(
    ids: readonly string[],
    priority: Priority = "foreground",
    refresh = false,
    withStatuses: boolean | ReadonlySet<string> = false,
    promote = true,
  ) {
    if (closed) throw new DOMException("Session closed", "AbortError");
    const unique = profileIds(ids);
    // Someone asks for a waiting identity outside the delay: read now.
    if (promote && liveWait && unique.some((id) => liveWait?.ids.has(id)))
      startLive();
    if (!refresh && unique.length > limit)
      throw new Error("Profile request exceeds the directory budget");
    // A hit marks the profile recently used, so the budget evicts profiles
    // nobody has asked for rather than the oldest ones still on screen.
    for (const id of unique) events.get(id);
    verified?.ensure(unique);
    const signal = controller.signal;
    const waiting = new Set<Promise<void>>();
    const missing = unique.filter((id) => {
      let batch = pending.get(id);
      // Don't join a read a waiting shrink would cancel: this name gets its own
      // read, and the rest of that page is still cancelled.
      if (batch && shrinking !== undefined && shrinkCancels(batch))
        batch = undefined;
      if (batch) {
        // Rejoin the equal read so the reader promotes it if still queued;
        // waiting on the old promise alone would leave it behind background work.
        if (priority === "foreground" && batch.priority === "background") {
          batch.priority = priority;
          if (batch.reading)
            void reader
              .read(
                [{ kinds: [0], authors: batch.authors, limit: PROFILE_PAGE }],
                { signal, priority },
              )
              .catch(() => {});
        }
        waiting.add(batch.work);
      }
      return (
        !batch &&
        (refresh ||
          !(
            // A folded page is loaded before its publish.
            baseProfiles.has(id) ||
            events.peek(id) ||
            (priority === "background" && knownAbsent(id))
          ))
      );
    });
    for (let offset = 0; offset < missing.length; offset += PROFILE_PAGE) {
      const authors = missing.slice(offset, offset + PROFILE_PAGE);
      let answered = false;
      const batch = {
        authors,
        priority,
        reading: false,
        refresh,
        cancel: new AbortController(),
        releases,
        work: Promise.resolve(),
      };
      batch.work = retryRead(
        async (signal) => {
          // A promotion during backoff applies to the next attempt instead.
          batch.reading = true;
          attempts.set(signal, batch);
          try {
            const result = await reader.read(
              [{ kinds: [0], authors, limit: PROFILE_PAGE }],
              { signal, priority: batch.priority },
            );
            answered = true;
            return result;
          } finally {
            batch.reading = false;
          }
        },
        AbortSignal.any([signal, batch.cancel.signal]),
      )
        .then((result) => {
          if (signal.aborted || batch.cancel.signal.aborted) return;
          // A foreground reader that joined this read gets its names at once.
          const fold = batch.priority === "background";
          const profiles = result.filter((event) =>
            authors.includes(event.pubkey),
          );
          take(profiles, fold);
          // A page at the limit may have left out authors who do have one.
          if (result.length < PROFILE_PAGE)
            missed(
              authors,
              new Set(profiles.map((event) => event.pubkey)),
              fold,
            );
        })
        .catch((error: unknown) => {
          // A shrink cancels a background read quietly; evictions() tells its
          // requester to ask again.
          if (batch.cancel.signal.aborted) return;
          // The old directory contract silently discards a retired success.
          if (!signal.aborted || !answered) throw error;
        })
        .finally(() => {
          for (const id of authors)
            if (pending.get(id) === batch) pending.delete(id);
          // A failed page ends its ensure early; publish the rest once idle.
          if (!pending.size) flush();
        });
      for (const id of authors) pending.set(id, batch);
      waiting.add(batch.work);
    }
    // Its own request at the names' priority, so a status answer can never
    // cost the names; waited on so the caller can warm status images with
    // avatars.
    const statusAuthors =
      withStatuses === true
        ? unique
        : withStatuses
          ? unique.filter((id) => withStatuses.has(id))
          : [];
    // Prefetch claims one bounded filter at a time. A live wait can have
    // collected several such claims, so keep taking pages until all are read.
    for (let claim = statuses?.prefetch(statusAuthors); claim; ) {
      const status = claim;
      waiting.add(
        reader.read([status.filter], { signal, priority }).then(
          (events) => status.settle(events),
          () => status.settle(),
        ),
      );
      claim =
        withStatuses === true ? undefined : statuses?.prefetch(statusAuthors);
    }
    await Promise.all(waiting);
    // Every caller sees its names published when its ensure resolves, also
    // one that joined another caller's read.
    flush();
  }
  function clear() {
    cancelLive();
    controller.abort();
    controller = new AbortController();
    pending.clear();
    absent.clear();
    events.clear();
    verified?.clear();
    baseCleared = true;
    fullRebuild = true;
    dirtyBase.clear();
    evictedEvents.clear();
    unnamed = new Set();
    generation++;
    // Notify even when nothing was loaded: an aborted read still needs a retry.
    publish(true);
  }
  function resize() {
    clearTimeout(shrinking);
    shrinking = undefined;
    let reserved = 0;
    for (const { members } of reservations)
      reserved = Math.max(reserved, members);
    const open = Math.min(PROFILE_CACHE_MAX, PROFILE_CACHE_BASE + reserved);
    const departed = open < opened;
    opened = open;
    const next = Math.max(open, held);
    if (next === limit && !departed) return;
    limit = next;
    verified?.resize(limit);
    let dropped = events.resize(limit, limit * PROFILE_ENTRY_BYTES) > 0;
    // A read asked for before the release would land as the newest entries
    // and push out names the next view just loaded. The next view's own reads,
    // foreground reads and reconnect refreshes keep going.
    if (departed)
      for (const batch of new Set(pending.values())) {
        if (!shrinkCancels(batch)) continue;
        batch.cancel.abort();
        for (const id of batch.authors)
          if (pending.get(id) === batch) pending.delete(id);
        cancelled++;
        dropped = true;
      }
    if (unnamed.size > limit) {
      unnamed = new Set([...unnamed].slice(-limit));
      dropped = true;
    }
    if (dropped) publish(true);
  }
  function reserve(members: number) {
    const reservation = {
      members: Number.isFinite(members) ? Math.max(0, Math.floor(members)) : 0,
    };
    reservations.add(reservation);
    resize();
    return () => {
      if (!reservations.delete(reservation) || closed) return;
      releases++;
      // Only the largest room held so far restarts the hold, so closing
      // smaller views cannot keep a large channel's room up indefinitely.
      const room = Math.min(
        PROFILE_CACHE_MAX,
        PROFILE_CACHE_BASE + reservation.members,
      );
      if (room >= held) {
        held = room;
        clearTimeout(holding);
        holding = setTimeout(() => {
          held = 0;
          resize();
        }, RELEASE_HOLD_MS);
      }
      // Shrink after the current task: a view that releases and reserves again
      // in one commit (a roster count change, a remount) keeps its profiles.
      shrinking ??= setTimeout(resize);
    };
  }
  const queries: ProfileQueries = Object.freeze({
    snapshot: () => snapshot,
    subscribe(listener: () => void, ids: readonly string[] = []) {
      const held = [...new Set(ids)];
      for (const id of held) {
        observed.set(id, (observed.get(id) ?? 0) + 1);
        events.get(id);
      }
      listeners.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
        for (const id of held) {
          const count = observed.get(id) ?? 0;
          if (count > 1) observed.set(id, count - 1);
          else observed.delete(id);
        }
      };
    },
    ensure: (
      ids: readonly string[],
      priority?: Priority,
      options?: { withStatuses?: boolean; live?: boolean },
    ) =>
      options?.live
        ? ensureLive(ids, options.withStatuses === true)
        : ensure(ids, priority, false, options?.withStatuses),
    event: (pubkey: string) => events.peek(pubkey),
    unnamed: () => unnamed,
    absent: (pubkey: string) => absent.has(pubkey),
    generation: () => generation,
    reserve,
    limit: () => opened,
    evictions: () => evictions + cancelled,
    cancelledReads: () => cancelled,
    verifiedAuthority: () => verified?.authority(),
    verifiedChecked: () => publishedVerifiedChecked,
    verifiedEvidence() {
      if (
        !publishedDiscoveryReady ||
        verifiedReplaySettled ||
        (verified &&
          (!verified.discoveryReady() ||
            verified.hasUnpublishedHeads() ||
            verified.authority() !== publishedAuthority))
      )
        return undefined;
      const current = verified?.checked();
      if (
        current &&
        current !== publishedVerifiedChecked &&
        [...publishedVerifiedChecked].some((key) => !current.has(key))
      )
        return undefined;
      return {
        authority: publishedAuthority,
        checked: publishedVerifiedChecked,
      };
    },
    // Held evidence and its projection become visible in the same publication.
    verifiedHeld: (pubkey: string) => publishedVerifiedHeads.has(pubkey),
    verifiedRevision: () => verifiedRevision,
    verifiedSince: (pubkey: string, revision: number) =>
      (acceptedAt.get(pubkey) ?? (revision < forgottenAt ? Infinity : 0)) >
      revision,
    owner: (pubkey: string) => {
      const event = events.peek(pubkey);
      return event ? owners.get(event) : undefined;
    },
  });
  let localProfiles = "";
  const unsubscribeLocal = local?.subscribe(() => {
    const signature = local
      .snapshot()
      .filter((item) => item.event.kind === 0 && item.delivery !== "failed")
      .map((item) => item.event.id)
      .join(":");
    if (signature === localProfiles) return;
    localProfiles = signature;
    publish();
  });
  // Archiving or unarchiving refolds namesake labels. An archive notification
  // never starts a read: a disconnect's `idle` must not read while offline.
  const unsubscribeArchives = archives?.subscribe(() => {
    if (!closed) fold();
  });
  // Each reader's own choice of name for verified people refolds every label.
  const unsubscribePreference = subscribeNamePreference(() => {
    if (closed) return;
    preference = undefined;
    fullRebuild = true;
    publish(true);
  });
  publish();
  return {
    queries,
    ensure,
    accept,
    clear,
    connected(value: boolean) {
      online = value;
      verified?.connected(value);
      if (value && waiting) publish();
    },
    reconnect() {
      verified?.connected(true);
      // Keep winning signed heads: a lagging or failed read must not roll them back.
      const ids = [...new Set([...events.keys(), ...pending.keys()])];
      controller.abort();
      controller = new AbortController();
      pending.clear();
      // A kind 0 published while offline was not delivered live.
      absent.clear();
      return ensure(ids, "background", true);
    },
    event: (id: string) => events.peek(id),
    /** Keep these identities' profiles through eviction, first ones first. */
    protect(ids: Iterable<string>) {
      kept = new Set([...new Set(ids)].slice(0, PROFILE_CACHE_BASE / 2));
    },
    /** Up to `count` held kind 0 events, least valued first: protected
     * identities last, the rest by least recent use. */
    recent: (count: number) => {
      const ids = events.keys();
      return [
        ...ids.filter((id) => !kept.has(id)),
        ...ids.filter((id) => kept.has(id)),
      ]
        .slice(-count)
        .flatMap((id) => {
          const event = events.peek(id);
          return event ? [event] : [];
        });
    },
    /** Up to `count` held verified heads, for the device mirror. */
    verifiedHeads: (count: number) => verified?.heads(count) ?? [],
    /** Verified heads an earlier session saved, shown as cached until checked. */
    restoreVerified(saved: readonly RelayEvent[]) {
      verified?.restore(saved);
      // Published now, so a restored session never starts without them.
      if (verifiedFlush !== undefined) flushVerified();
    },
    stats: () => events.stats(),
    dispose() {
      closed = true;
      verified?.dispose();
      unsubscribeLocal?.();
      unsubscribePreference();
      unsubscribeArchives?.();
      clear();
      // After clear(): disposing the verified directory schedules a flush.
      clearTimeout(verifiedFlush);
      clearTimeout(shrinking);
      clearTimeout(holding);
      listeners.clear();
      observed.clear();
    },
  };
}
export type ProfileDirectory = ReturnType<typeof createProfileDirectory>;
