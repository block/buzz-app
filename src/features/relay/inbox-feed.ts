import { createInboxReactions } from "./inbox-reactions";
import { viewerMember } from "./membership";
import { byteSize } from "./budget";
import type { ChannelQueries } from "./contracts";
import type { RelayEvent, ReadFilter } from "./events";
import { LIVE_RESUME_LAG } from "./live";
import type { RelayReader } from "./reader";
import { freezeArray } from "../../shared/freeze-array.ts";

const mentionKinds = [9, 40002];
const cursorOf = (event: RelayEvent) => ({
  until: event.created_at,
  before_id: event.id,
});
const older = (event: RelayEvent, cursor: ReturnType<typeof cursorOf>) =>
  event.created_at < cursor.until ||
  (event.created_at === cursor.until && event.id > cursor.before_id);
export type InboxFeedSnapshot = Readonly<{
  status: "idle" | "loading" | "ready" | "error";
  error?: string | undefined;
  /** Exact addressed targets whose stored edits/deletions are not settled. */
  incomplete: readonly string[];
}>;

/** The session owns finite, verified, viewer-addressed history. No new live route,
 * polling, or parallel channel store. Current membership gates completeness targets. */
export function createInboxFeed({
  viewer,
  reactionReader,
  relayAuthor,
  signingAuthority,
  channels,
  reader,
  addressedRead,
  retainedEvent,
  retainedEditIds,
  notify = (listener) => listener(),
}: {
  viewer: string;
  reactionReader?: RelayReader;
  relayAuthor?: string | undefined;
  signingAuthority?: string | undefined;
  channels: ChannelQueries;
  reader: RelayReader;
  /** Private lookups in the existing bounded unread evidence owner. */
  retainedEvent: (id: string) => RelayEvent | undefined;
  retainedEditIds: (ids: readonly string[]) => readonly string[];
  /** Verified session admission calls prepare before publishing unread evidence. */
  addressedRead: (
    filter: ReadFilter,
    signal: AbortSignal,
    prepare: (events: readonly RelayEvent[]) => void,
  ) => Promise<readonly RelayEvent[]>;
  notify?: (listener: () => void) => void;
}) {
  const reactions = createInboxReactions({
    reader: reactionReader ?? reader,
    viewer,
    channels,
    relayAuthor,
    signingAuthority,
    notify,
  });
  let closed = false;
  let epoch = 0;
  let work: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let requested = false;
  /** The complete read a resume continues, as the unix second it started and
   * the channels that admitted rows then. Cleared whenever held rows are. */
  let completed: { at: number; channels: ReadonlySet<string> } | undefined;
  /** Addressed ids whose edits and deletions that read settled. */
  let settled = new Set<string>();
  let snapshot: InboxFeedSnapshot = Object.freeze({
    status: "idle",
    incomplete: [],
  });
  const listeners = new Set<() => void>();
  // Metadata can hide a row without revoking access. Settle its overlays before
  // later ordinary metadata can reveal the retained mention.
  const admitted = (event: RelayEvent) => {
    if (!event.tags.some(([name, value]) => name === "p" && value === viewer))
      return false;
    const hs = event.tags.filter(([name]) => name === "h");
    return (
      hs.length === 0 ||
      (hs.length === 1 &&
        channels
          .list()
          .channels.some(
            (channel) =>
              channel.id === hs[0]?.[1] &&
              !channel.huddle &&
              !channel.cached &&
              viewerMember(channel, viewer),
          ))
    );
  };
  function project(events: readonly RelayEvent[]) {
    return freezeArray(
      events.filter(
        (event) => mentionKinds.includes(event.kind) && admitted(event),
      ),
    );
  }
  function publish(patch: Partial<InboxFeedSnapshot>) {
    if (closed) return;
    snapshot = Object.freeze({
      ...snapshot,
      ...patch,
    });
    for (const listener of listeners) notify(listener);
  }
  const admittedChannels = () =>
    new Set(
      channels
        .list()
        .channels.filter(
          (channel) =>
            !channel.huddle && !channel.cached && viewerMember(channel, viewer),
        )
        .map((channel) => channel.id),
    );
  async function overlays(
    ids: readonly string[],
    kinds: readonly number[],
    signal: AbortSignal,
    since?: number,
  ) {
    if (!ids.length) return [];
    const collected: RelayEvent[] = [];
    let cursor: ReturnType<typeof cursorOf> | undefined;
    for (;;) {
      const page = [
        ...(await reader.read(
          [
            {
              kinds,
              "#e": ids,
              ...(since === undefined ? {} : { since }),
              limit: 500,
              ...(cursor ?? {}),
            },
          ],
          { signal },
        )),
      ].sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));
      const previous = cursor;
      if (previous && page.some((event) => !older(event, previous)))
        throw new Error("Inbox message updates did not advance. Retry inbox.");
      collected.push(...page);
      if (collected.length > 2000 || byteSize(collected) > 4 * 1024 * 1024)
        throw new Error(
          "Inbox message updates exceed the read budget. Retry inbox.",
        );
      const last = page.at(-1);
      if (!last) return collected;
      cursor = cursorOf(last);
      // Authorized responses can have short pages. Only empty ends the walk.
    }
  }
  /** Edits and deletions of `ids`, then deletions of those edits. */
  async function settle(
    ids: readonly string[],
    signal: AbortSignal,
    since?: number,
  ) {
    if (!ids.length) return;
    const updates = await overlays(ids, [40003, 5, 9005], signal, since);
    const edits = updates.filter((event) => event.kind === 40003);
    await overlays(
      [
        ...new Set([
          ...retainedEditIds(ids),
          ...edits.map((event) => event.id),
        ]),
      ],
      [5, 9005],
      signal,
      since,
    );
  }
  /** `resume` continues the last complete read after a drop instead of reading
   * the full window again. */
  async function read(resume: boolean) {
    if (closed) return;
    if (work) return work;
    requested = true;
    const generation = epoch;
    const started = Math.floor(Date.now() / 1000);
    const startChannels = admittedChannels();
    const unsettled = new Set(snapshot.incomplete);
    // A channel admitted since may hold addressed rows older than the cursor.
    const since =
      resume &&
      completed &&
      [...startChannels].every((id) => completed?.channels.has(id))
        ? completed.at - LIVE_RESUME_LAG
        : undefined;
    const owned = new AbortController();
    controller = owned;
    // Do not clear incomplete targets on retry: the new first read can re-admit
    // the old body before its stored overlays are checked again.
    work = (async () => {
      try {
        // Bounded addressed chat history; nonchat and approvals belong elsewhere.
        const mentionFilter: ReadFilter = {
          kinds: mentionKinds,
          "#p": [viewer],
          ...(since === undefined ? {} : { since }),
          limit: 50,
        };
        const mentions = await addressedRead(
          mentionFilter,
          owned.signal,
          (events) => {
            if (closed || generation !== epoch || owned.signal.aborted) return;
            const ids = project(events).map((event) => event.id);
            if (ids.length)
              publish({
                incomplete: freezeArray([
                  ...new Set([...snapshot.incomplete, ...ids]),
                ]),
              });
          },
        );
        if (closed || generation !== epoch) return;
        // Retry older failed targets even when newer addressed rows pushed them
        // beyond the latest page; never clear an unchecked exact ID.
        const targets = [
          ...new Set([
            ...snapshot.incomplete,
            ...project(mentions).map((event) => event.id),
          ]),
        ];
        // A held row's stored overlays all predate the last read, so only
        // those created after the cursor can be new. An unsettled id reads in
        // full, as does everything when there is no cursor.
        const held =
          since === undefined
            ? []
            : [...settled].filter((id) => !unsettled.has(id));
        const heldSet = new Set(held);
        await settle(
          targets.filter((id) => !heldSet.has(id)),
          owned.signal,
        );
        for (let i = 0; i < held.length; i += 100)
          await settle(held.slice(i, i + 100), owned.signal, since);
        if (closed || generation !== epoch) return;
        completed = { at: started, channels: startChannels };
        settled = new Set(
          [...settled, ...targets].filter((id) => retainedEvent(id)),
        );
        publish({
          status: "ready",
          incomplete: [],
          error: undefined,
        });
      } catch (error) {
        if (closed || generation !== epoch || owned.signal.aborted) return;
        publish({
          status: "error",
          error:
            error instanceof Error
              ? error.message
              : "Inbox history unavailable",
        });
      }
    })().finally(() => {
      if (controller === owned) {
        controller = undefined;
        work = undefined;
      }
    });
    if (generation === epoch && controller === owned)
      publish({ status: "loading", error: undefined });
    return work;
  }
  function clear(incomplete: readonly string[] = []) {
    reactions.clear();
    completed = undefined;
    settled = new Set();
    epoch++;
    controller?.abort();
    controller = undefined;
    work = undefined;
    // Previously demanded data recovers explicitly or through reconnect.
    publish({ status: "idle", incomplete, error: undefined });
  }
  const retainedIncomplete = () =>
    freezeArray(snapshot.incomplete.filter((id) => retainedEvent(id)));
  return Object.freeze({
    reactions,
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // A stale feed reads again where it left off; an explicit refresh is full.
    ensure: () =>
      work ?? (snapshot.status === "idle" ? read(true) : Promise.resolve()),
    refresh: () => read(false),
    stale() {
      reactions.stale();
      epoch++;
      controller?.abort();
      controller = undefined;
      work = undefined;
      publish({
        status: "idle",
        incomplete: retainedIncomplete(),
        error: undefined,
      });
    },
    reconnect() {
      reactions.reconnect();
      // Nothing shows the feed: `stale` left it idle, so showing it reads then.
      if (requested && listeners.size) void read(true);
    },
    clear: () => clear(),
    purge: () => clear(retainedIncomplete()),
    dispose() {
      reactions.dispose();
      closed = true;
      epoch++;
      controller?.abort();
      controller = undefined;
      work = undefined;
      // Retained capabilities expose no retired content; do not notify dead consumers.
      snapshot = Object.freeze({
        status: "idle",
        incomplete: [],
      });
      listeners.clear();
    },
  });
}
