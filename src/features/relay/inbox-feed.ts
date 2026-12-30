import { createInboxReactions } from "./inbox-reactions";
import { viewerMember } from "./membership";
import { listByteSize } from "./budget";
import type { ChannelQueries } from "./contracts";
import type { ReadFilter, RelayEvent } from "./events";
import {
  LARGE_READ_DEADLINE_MS,
  type Priority,
  type ReadOptions,
  type RelayReader,
} from "./reader";
import { isTransientFailure, RelayReadTooLarge } from "./errors";

const mentionKinds = [9, 40002];
const updateKinds = [40003, 5, 9005];
/** DMs and agents' replies tag the viewer too, so a small page fills with them
 * and an older mention never reaches Activity. */
const MENTION_LIMIT = 500;
/** Ids per updates walk, so its filter fits the request budget. */
const UPDATE_IDS = 250;
/** Reads over a size budget are halved until they ask for this few. */
const SMALLEST_READ = 50;
/** Updates read for one group. */
const UPDATE_EVENTS = 2000;
const UPDATE_BYTES = 4 * 1024 * 1024;
/** One admission, so it fits in the room full unread evidence makes at once. */
const ADMIT_EVENTS = 1000;
const ADMIT_BYTES = 2 * 1024 * 1024;
class UpdatesTooLarge extends Error {
  constructor() {
    super("Inbox message updates exceed the read budget. Retry inbox.");
  }
}
/** The relay's mentions-of-me read with its group opt-in (NIP-11
 * `live_mentions.reader_groups`): it also returns events that `g`-tag a group
 * the reader is in, resolved by the relay when it reads. */
const MENTIONS_OF_ME = ["buzz:mentions", "buzz:mentions-groups"];
/** Group reads always carry a window: their cost grows with how many group
 * mentions it holds. */
const GROUP_MENTIONS_WINDOW_SECONDS = 30 * 24 * 60 * 60;
const cursorOf = (event: RelayEvent) => ({
  until: event.created_at,
  before_id: event.id,
});
const newestFirst = (a: RelayEvent, b: RelayEvent) =>
  b.created_at - a.created_at || a.id.localeCompare(b.id);
const older = (event: RelayEvent, cursor: ReturnType<typeof cursorOf>) =>
  event.created_at < cursor.until ||
  (event.created_at === cursor.until && event.id > cursor.before_id);
/** The updates in `events` that name one of `targets`, which gains each edit
 * found. Edits go first: a batch can list a deletion before the edit it removes. */
function updatesOf(events: readonly RelayEvent[], targets: Set<string>) {
  const edits = events.filter((event) => event.kind === 40003);
  const deletions = events.filter((event) => [5, 9005].includes(event.kind));
  return [...edits, ...deletions].filter((event) => {
    if (!event.tags.some(([name, id]) => name === "e" && id && targets.has(id)))
      return false;
    if (event.kind === 40003) targets.add(event.id);
    return true;
  });
}
/** Settled events as the batches to admit, oldest mentions first, so what unread
 * evidence evicts to make room is never newer. Each batch is a list of linked
 * sets, which keep an update beside every event it names: the session withholds
 * one whose target it can't find. */
function admissionBatches(settled: readonly RelayEvent[]) {
  const events = [
    ...new Map(settled.map((event) => [event.id, event])).values(),
  ];
  const parents = new Map<string, string>();
  const root = (id: string) => {
    let at = id;
    for (let up = parents.get(at); up !== undefined; up = parents.get(at))
      at = up;
    return at;
  };
  for (const event of events)
    if (updateKinds.includes(event.kind))
      for (const [name, id] of event.tags) {
        if (name !== "e" || !id) continue;
        const from = root(event.id);
        const to = root(id);
        if (from !== to) parents.set(from, to);
      }
  const linked = new Map<
    string,
    { events: RelayEvent[]; mentions: number; newest: number; bytes: number }
  >();
  for (const event of events) {
    const key = root(event.id);
    const set = linked.get(key) ?? {
      events: [],
      mentions: 0,
      newest: 0,
      bytes: 0,
    };
    linked.set(key, set);
    set.events.push(event);
    set.bytes += listByteSize([event]);
    if (!mentionKinds.includes(event.kind)) continue;
    set.mentions++;
    set.newest = Math.max(set.newest, event.created_at);
  }
  const batches: RelayEvent[][][] = [];
  let count = 0;
  let mentions = 0;
  let bytes = 0;
  for (const set of [...linked.values()].sort((a, b) => a.newest - b.newest)) {
    let batch = batches.at(-1);
    if (
      !batch ||
      count + set.events.length > ADMIT_EVENTS ||
      mentions + set.mentions > UPDATE_IDS ||
      bytes + set.bytes > ADMIT_BYTES
    ) {
      batch = [];
      batches.push(batch);
      count = 0;
      mentions = 0;
      bytes = 0;
    }
    batch.push(set.events);
    count += set.events.length;
    mentions += set.mentions;
    bytes += set.bytes;
  }
  return batches;
}
export type InboxFeedSnapshot = Readonly<{
  status: "idle" | "loading" | "ready" | "error";
  error?: string | undefined;
  /** The error is one session recovery retries (see loadState). */
  transient?: true | undefined;
}>;

/** The session owns finite, verified, viewer-addressed history. No new live route,
 * polling, or parallel channel store. Mentions are read outside the session and
 * admitted together with their settled edits and deletions, so Activity never
 * shows an old or deleted body, and rows it already shows keep their preview. */
export function createInboxFeed({
  viewer,
  relayAuthor,
  signingAuthority,
  channels,
  reader,
  reactionReader = reader,
  admit,
  retainedEditIds,
  recoverable = () => true,
  groupMentions,
  notify = (listener) => listener(),
}: {
  viewer: string;
  relayAuthor?: string | undefined;
  signingAuthority?: string | undefined;
  channels: ChannelQueries;
  /** Verified relay answers that nothing in the session has admitted. */
  reader: RelayReader;
  /** The same for reactions, which retry their later reads on their own. */
  reactionReader?: RelayReader;
  /** Admits settled mentions and updates in a single batch. Throws, admitting
   * nothing, when an update is withheld or `signal` or access has moved on.
   * `viaGroup` names those the group read returned for their groups, which
   * mention the viewer (see `groupMentions.mark`). */
  admit: (
    events: readonly RelayEvent[],
    signal: AbortSignal,
    viaGroup: readonly string[],
  ) => void;
  /** Private lookup in the existing bounded unread evidence owner. */
  retainedEditIds: (ids: readonly string[]) => readonly string[];
  /** Whether a failure now may be left to session recovery; one before the
   * first reconnect refresh is left to that refresh. */
  recoverable?: () => boolean;
  /** Where the relay advertises `live_mentions.reader_groups`. `read` is
   * `reader` for the group read, undefined when the relay refuses it, as a
   * server with group mentions off does; `mark` records admitted events that
   * read returned for their groups, which mention the viewer by construction,
   * and has unread classify them again. */
  groupMentions?: Readonly<{
    read: (
      filter: ReadFilter,
      settings: ReadOptions,
    ) => Promise<readonly RelayEvent[] | undefined>;
    mark: (ids: readonly string[]) => void;
  }>;
  notify?: (listener: () => void) => void;
}) {
  const reactions = createInboxReactions({
    reader: reactionReader,
    viewer,
    channels,
    relayAuthor,
    signingAuthority,
    recoverable,
    notify,
  });
  let closed = false;
  let epoch = 0;
  let work: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let requested = false;
  // Kept once reduced, so a reconnect does not fetch an oversized page again.
  const pageLimit = { direct: MENTION_LIMIT, groups: MENTION_LIMIT };
  /** The refused group read is logged once per connection. */
  let refusalLogged = false;
  /** Live updates of what the running refresh has read but not admitted: the
   * session drops an update whose target it does not hold. */
  let arrivals:
    | { targets: Set<string>; updates: Map<string, RelayEvent> }
    | undefined;
  let snapshot: InboxFeedSnapshot = Object.freeze({ status: "idle" });
  const listeners = new Set<() => void>();
  const direct = (event: RelayEvent) =>
    event.tags.some(([name, value]) => name === "p" && value === viewer);
  const grouped = (event: RelayEvent) =>
    event.tags.some(([name]) => name === "g");
  // Metadata can hide a row without revoking access. Settle its overlays before
  // later ordinary metadata can reveal the retained mention.
  const joined = (event: RelayEvent) => {
    const hs = event.tags.filter(([name]) => name === "h");
    return (
      hs.length === 1 &&
      channels
        .list()
        .channels.some(
          (channel) =>
            channel.id === hs[0]?.[1] &&
            !channel.huddle &&
            !channel.cached &&
            viewerMember(channel, viewer),
        )
    );
  };
  function publish(patch: Partial<InboxFeedSnapshot>) {
    if (closed) return;
    snapshot = Object.freeze({
      ...snapshot,
      ...patch,
    });
    for (const listener of listeners) notify(listener);
  }
  /** Reads the stored updates of `mentions` into `settled`, halving a group
   * that is too large. One that still fails is left out without holding up the
   * others; resolves to the first such error. */
  async function settle(
    mentions: readonly RelayEvent[],
    settled: RelayEvent[],
    signal: AbortSignal,
    priority: Priority,
  ): Promise<unknown> {
    if (!mentions.length) return;
    if (mentions.length <= UPDATE_IDS)
      try {
        const updates = await readUpdates(mentions, signal, priority);
        settled.push(...mentions, ...updates);
        return;
      } catch (error) {
        if (signal.aborted || isTransientFailure(error)) throw error;
        if (
          mentions.length <= SMALLEST_READ ||
          !(
            error instanceof UpdatesTooLarge ||
            error instanceof RelayReadTooLarge
          )
        )
          return error;
      }
    const middle = Math.ceil(mentions.length / 2);
    const first = await settle(
      mentions.slice(0, middle),
      settled,
      signal,
      priority,
    );
    const second = await settle(
      mentions.slice(middle),
      settled,
      signal,
      priority,
    );
    return first ?? second;
  }
  /** Every edit and deletion of `mentions`, and every deletion of those edits. */
  async function readUpdates(
    mentions: readonly RelayEvent[],
    signal: AbortSignal,
    priority: Priority,
  ) {
    const found = new Map<string, RelayEvent>();
    const collect = (events: readonly RelayEvent[]) => {
      for (const event of events)
        if (updateKinds.includes(event.kind)) found.set(event.id, event);
      if (
        found.size > UPDATE_EVENTS ||
        listByteSize([...found.values()]) > UPDATE_BYTES
      )
        throw new UpdatesTooLarge();
    };
    const ids = mentions.map((event) => event.id);
    await walk(ids, updateKinds, collect, signal, priority);
    // Read after the walk, so edits that arrived live meanwhile count.
    collect(arrived(ids));
    const edits = [
      ...new Set([
        ...retainedEditIds(ids),
        ...[...found.values()]
          .filter((event) => event.kind === 40003)
          .map((event) => event.id),
      ]),
    ];
    for (const id of edits) arrivals?.targets.add(id);
    for (let at = 0; at < edits.length; at += UPDATE_IDS)
      await walk(
        edits.slice(at, at + UPDATE_IDS),
        [5, 9005],
        collect,
        signal,
        priority,
      );
    return [...found.values()];
  }
  /** Live updates of `ids`, and of the edits among those updates. */
  const arrived = (ids: readonly string[]) =>
    updatesOf([...(arrivals?.updates.values() ?? [])], new Set(ids));
  /** Collects every stored update of `ids`, page by page. */
  async function walk(
    ids: readonly string[],
    kinds: readonly number[],
    collect: (events: readonly RelayEvent[]) => void,
    signal: AbortSignal,
    priority: Priority,
  ) {
    let cursor: ReturnType<typeof cursorOf> | undefined;
    for (;;) {
      const page = [
        ...(await reader.read(
          [
            {
              kinds,
              "#e": ids,
              limit: 500,
              ...(cursor ?? {}),
            },
          ],
          { signal, priority, deadlineMs: LARGE_READ_DEADLINE_MS },
        )),
      ].sort(newestFirst);
      const previous = cursor;
      if (previous && page.some((event) => !older(event, previous)))
        throw new Error("Inbox message updates did not advance. Retry inbox.");
      collect(page);
      const last = page.at(-1);
      if (!last) return;
      cursor = cursorOf(last);
      // Authorized responses can have short pages. Only empty ends the walk.
    }
  }
  /** Reads a page of mentions, halving it while it is over the size budget. */
  async function readFitting<T>(
    side: keyof typeof pageLimit,
    read: (limit: number) => Promise<T>,
    current: () => boolean,
  ): Promise<T> {
    for (;;)
      try {
        return await read(pageLimit[side]);
      } catch (error) {
        if (
          !(error instanceof RelayReadTooLarge) ||
          pageLimit[side] <= SMALLEST_READ ||
          !current()
        )
          throw error;
        pageLimit[side] = Math.floor(pageLimit[side] / 2);
      }
  }
  /** Mentions of the groups the viewer is in, at parity with `#p`: the relay
   * resolves which groups are theirs when it reads, so every event it returns
   * mentions them. A refused read adds none and keeps those already loaded;
   * the next refresh asks again. */
  async function readGroupMentions(
    groups: NonNullable<typeof groupMentions>,
    settings: ReadOptions,
    current: () => boolean,
  ): Promise<readonly RelayEvent[]> {
    const since = Math.floor(Date.now() / 1000) - GROUP_MENTIONS_WINDOW_SECONDS;
    const page = await readFitting(
      "groups",
      (limit) =>
        groups.read(
          {
            kinds: mentionKinds,
            "#p": [viewer],
            "#t": MENTIONS_OF_ME,
            since,
            limit,
          },
          settings,
        ),
      current,
    );
    if (!page && current()) {
      if (!refusalLogged)
        console.warn("The relay refused the group mentions read.");
      refusalLogged = true;
    }
    return (page ?? []).filter((event) => direct(event) || grouped(event));
  }
  async function refresh(priority: Priority = "foreground") {
    if (closed) return;
    if (work) return work;
    requested = true;
    const generation = epoch;
    const owned = new AbortController();
    controller = owned;
    work = (async () => {
      try {
        const current = () =>
          !closed && generation === epoch && !owned.signal.aborted;
        const settings: ReadOptions = {
          signal: owned.signal,
          priority,
          deadlineMs: LARGE_READ_DEADLINE_MS,
        };
        const shown = new Set<string>();
        /** Linked events the last `load` could not admit, and the first error. */
        let refused: RelayEvent[] = [];
        let refusal: unknown;
        /** Settles the page's mentions and admits them, leaving out those that
         * fail; resolves to the first error from settling. Events an earlier
         * page had refused are tried again beside it: an update can name a
         * mention on each page. */
        const load = async (
          page: readonly RelayEvent[],
          viaGroup: ReadonlySet<string>,
        ): Promise<unknown> => {
          const mentions = page
            .filter(
              (event) => mentionKinds.includes(event.kind) && joined(event),
            )
            .sort(newestFirst);
          arrivals ??= { targets: new Set(), updates: new Map() };
          for (const event of mentions) arrivals.targets.add(event.id);
          const settled: RelayEvent[] = [];
          const failure = await settle(
            mentions,
            settled,
            owned.signal,
            priority,
          ).catch((error: unknown) => error);
          /** Halves a refused batch, so an update that can't be verified holds
           * back only the mentions linked to it. */
          const admitSets = (sets: readonly RelayEvent[][]) => {
            if (!current()) return;
            const events = sets.flat();
            try {
              admit(
                events,
                owned.signal,
                events.flatMap(({ id }) => (viaGroup.has(id) ? [id] : [])),
              );
              for (const event of events) shown.add(event.id);
            } catch (error) {
              if (sets.length === 1) {
                refusal ??= error;
                refused.push(...events);
                return;
              }
              const middle = Math.ceil(sets.length / 2);
              admitSets(sets.slice(0, middle));
              admitSets(sets.slice(middle));
            }
          };
          settled.push(...refused);
          refused = [];
          refusal = undefined;
          // In one pass, so Activity changes once.
          const late = arrived(settled.map((event) => event.id));
          for (const batch of admissionBatches([...settled, ...late]))
            admitSets(batch);
          return failure;
        };
        // Bounded addressed chat history; nonchat and approvals belong elsewhere.
        const page = (
          await readFitting(
            "direct",
            (limit) =>
              reader.read(
                [{ kinds: mentionKinds, "#p": [viewer], limit }],
                settings,
              ),
            current,
          )
        ).filter(direct);
        if (!current()) return;
        let failure = await load(page, new Set());
        if (!current()) return;
        // The viewer's own mentions are shown first, so no failure or retry of
        // the group read holds them back.
        if (groupMentions && !(failure && isTransientFailure(failure)))
          try {
            const found = await readGroupMentions(
              groupMentions,
              settings,
              current,
            );
            if (!current()) return;
            const viaGroup = new Set(
              found.filter(grouped).map((event) => event.id),
            );
            groupMentions.mark([...viaGroup].filter((id) => shown.has(id)));
            // Admitting these can evict a direct mention with its edits, so
            // its copy here must not return without them.
            const own = new Set(page.map((event) => event.id));
            const groupFailure = await load(
              found.filter((event) => !own.has(event.id)),
              viaGroup,
            );
            failure ??= groupFailure;
          } catch (error) {
            failure ??= error;
          }
        if (!current()) return;
        failure ??= refusal;
        if (failure) throw failure;
        publish({ status: "ready", error: undefined, transient: undefined });
      } catch (error) {
        if (closed || generation !== epoch || owned.signal.aborted) return;
        publish({
          status: "error",
          error:
            error instanceof Error
              ? error.message
              : "Inbox history unavailable",
          // Asked when it fails: a read that outlasts the first reconnect
          // refresh, which joined it, is recovery's to retry.
          transient: (isTransientFailure(error) && recoverable()) || undefined,
        });
      }
    })().finally(() => {
      if (controller === owned) retire();
    });
    if (generation === epoch && controller === owned)
      publish({
        status: "loading",
        ...(priority === "foreground" && {
          error: undefined,
          transient: undefined,
        }),
      });
    return work;
  }
  function retire() {
    controller = undefined;
    work = undefined;
    arrivals = undefined;
  }
  /** Ends the running refresh. Previously demanded data recovers explicitly or
   * through reconnect. */
  function reset() {
    epoch++;
    controller?.abort();
    retire();
    publish({ status: "idle", error: undefined, transient: undefined });
  }
  return Object.freeze({
    reactions,
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ensure: () =>
      work ?? (snapshot.status === "idle" ? refresh() : Promise.resolve()),
    refresh: () => refresh(),
    /** Session recovery's retry: demanded work that failed transiently reads
     * again once, in the background; recovery owns the backoff. */
    recover() {
      // The scheduler retries only transient errors, but a credential change
      // retries refusals too.
      if (requested && snapshot.status === "error") void refresh("background");
    },
    /** Live events, whether or not the session could admit them. */
    receive(events: readonly RelayEvent[]) {
      if (!arrivals) return;
      for (const event of updatesOf(events, arrivals.targets))
        arrivals.updates.set(event.id, event);
    },
    stale() {
      reactions.stale();
      reset();
    },
    reconnect() {
      reactions.reconnect();
      refusalLogged = false;
      if (requested) void refresh();
    },
    clear() {
      reactions.clear();
      reset();
    },
    dispose() {
      reactions.dispose();
      closed = true;
      epoch++;
      controller?.abort();
      retire();
      // Retained capabilities expose no retired content; do not notify dead consumers.
      snapshot = Object.freeze({ status: "idle" });
      listeners.clear();
    },
  });
}
