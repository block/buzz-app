// The pull requests followed in the channels shown: each channel's current
// `github.pull` and `github.hook` artifacts, kept current by one NIP-AR sync
// each. A card is trusted when the publisher of the live hook it names signed
// it, and shows only on that publisher's own announcement; it never speaks for
// the pull request anywhere else it is linked. A sync can fail for good, as
// when a channel holds more cards than one sync carries; then each watched
// announcement's cards are read instead, and read again every minute.
import type { VerifiedEvent } from "nostr-tools";
import type { RelayData } from "../../features/relay/service";
import type { RelaySession } from "../../features/relay/session";
import { ARTIFACT_REVISION_KIND } from "../../features/relay/artifact-sync";
import { HOOK_TYPE, parseHook, type Hook } from "./hooks";
import { PULL_TYPE, parseCard, trust, type PullRecord } from "./relay-pull";

/** How long a channel's sync outlives its last reader, so a timeline that
 * scrolls a card away and back does not start it again. */
export const SYNC_LINGER_MS = 60_000;

export type RelayPulls = Readonly<{
  /** Syncs `channel`'s pull requests while watched, and a while after;
   * `root` is an announcement shown there. */
  watch(channel: string, root?: string): () => void;
  subscribe(listener: () => void): () => void;
  /** The newest record rooted on announcement `id` that `author`, the
   * announcement's signer and the hook's publisher, wrote. */
  byRoot(id: string, author: string): PullRecord | undefined;
  dispose(): void;
}>;

type View = ReturnType<RelaySession["artifacts"]["sync"]>;
type Held = { view: View; stop(): void };

type Synced = {
  /** Every `github.pull` the channel holds; it can outgrow one sync. */
  cards: Held | undefined;
  /** The channel's live hooks, which decide trust; few, so it stays live. */
  hooks: Held | undefined;
  readers: number;
  timer?: ReturnType<typeof setTimeout> | undefined;
  /** Reads watched roots again while a sync is down. */
  refresh?: ReturnType<typeof setInterval> | undefined;
  /** Each shown announcement, with how many cards show it. */
  roots: Map<string, number>;
  /** Each watched root's cards and their hooks, read while a sync is down. */
  read: Map<string, readonly VerifiedEvent[]>;
  /** Bumped when the syncs recover, so a read still on its way is dropped. */
  generation: number;
};

const down = (held: Held | undefined) => {
  const status = held?.view.snapshot().status;
  return !held || status === "error" || status === "unsupported";
};
const failed = (entry: Synced) => down(entry.cards) || down(entry.hooks);

const READ_CARDS = 100;
/** How often a watched root's cards are read again while a sync is down. */
export const REREAD_MS = 60_000;

const ofType = (event: VerifiedEvent, type: string) =>
  event.tags.some((entry) => entry[0] === "type" && entry[1] === type);

/** Each live hook, by channel and `d`. */
function hooksOf(events: readonly VerifiedEvent[]) {
  const hooks = new Map<string, Hook>();
  for (const event of events) {
    const hook = parseHook(event);
    const channel = event.tags.find((entry) => entry[0] === "h")?.[1];
    if (hook && channel) hooks.set(`${channel}\0${hook.d}`, hook);
  }
  return hooks;
}

const sameRecords = (
  a: ReadonlyMap<string, PullRecord>,
  b: ReadonlyMap<string, PullRecord>,
) =>
  a.size === b.size && [...a].every(([key, record]) => b.get(key) === record);

export function createRelayPulls(session: RelaySession): RelayPulls {
  const listeners = new Set<() => void>();
  const synced = new Map<string, Synced>();
  // Cards are parsed once each; trust is decided again on every rebuild,
  // since it follows the hooks.
  const cards = new WeakMap<VerifiedEvent, PullRecord | null>();
  const trusted = new WeakMap<PullRecord, PullRecord>();
  let roots = new Map<string, PullRecord>();
  const rootKey = (root: string, author: string) => `${root}\0${author}`;
  const cardOf = (event: VerifiedEvent) => {
    let card = cards.get(event);
    if (card === undefined) {
      card = parseCard(event) ?? null;
      cards.set(event, card);
    }
    return card ?? undefined;
  };
  /** The same object for the same trusted card, so an unchanged rebuild
   * notifies no one. */
  const stable = (card: PullRecord, record: PullRecord) => {
    if (record === card) return card;
    const held = trusted.get(card);
    if (held && held.publisher === record.publisher) return held;
    trusted.set(card, record);
    return record;
  };
  /** The newest trusted card on each announcement, by root and publisher. */
  const rootsOf = (
    events: readonly VerifiedEvent[],
    hookOf: (channel: string, d: string) => Hook | undefined,
  ) => {
    const found = new Map<string, PullRecord>();
    for (const event of events) {
      const card = cardOf(event);
      const vouched = card && trust(card, event.pubkey, hookOf);
      if (!card || !vouched?.publisher) continue;
      const record = stable(card, vouched);
      if (!record.root) continue;
      const at = rootKey(record.root, vouched.publisher);
      const rooted = found.get(at);
      if (!rooted || rooted.createdAt < record.createdAt) found.set(at, record);
    }
    return found;
  };
  /** Each live sync's events of `type`, else what the reads found. */
  const eventsOf = (entry: Synced, held: Held | undefined, type: string) =>
    down(held)
      ? [...entry.read.values()].flat().filter((event) => ofType(event, type))
      : (held?.view.snapshot().events ?? []);
  const rebuild = () => {
    const entries = [...synced.values()];
    const hooks = hooksOf(
      entries.flatMap((entry) => eventsOf(entry, entry.hooks, HOOK_TYPE)),
    );
    const nextRoots = rootsOf(
      entries.flatMap((entry) => eventsOf(entry, entry.cards, PULL_TYPE)),
      (channel, d) => hooks.get(`${channel}\0${d}`),
    );
    if (sameRecords(roots, nextRoots)) return;
    roots = nextRoots;
    for (const listener of [...listeners]) listener();
  };
  /** Reads the cards rooted on `root` and their hooks, standing in for a
   * sync that is down. */
  const readRoot = async (channel: string, entry: Synced, root: string) => {
    const read = session.snapshotRead;
    if (!read) return;
    const { generation } = entry;
    const cards = await read(
      [
        {
          kinds: [ARTIFACT_REVISION_KIND],
          "#h": [channel],
          "#type": [PULL_TYPE],
          "#root": [root],
          artifact: "current",
          limit: READ_CARDS,
        },
      ],
      { priority: "background" },
    );
    const hooks = [
      ...new Set(
        cards.flatMap((event) =>
          event.tags
            .filter((entry) => entry[0] === "hook" && entry[1])
            .map((entry) => entry[1] as string),
        ),
      ),
    ].slice(0, READ_CARDS);
    const found = hooks.length
      ? await read(
          [
            {
              kinds: [ARTIFACT_REVISION_KIND],
              "#h": [channel],
              "#type": [HOOK_TYPE],
              "#d": hooks,
              artifact: "current",
              limit: hooks.length,
            },
          ],
          { priority: "background" },
        )
      : [];
    if (
      synced.get(channel) !== entry ||
      // A recovery bumps the generation, and an unwatch drops the root.
      entry.generation !== generation ||
      !entry.read.has(root)
    )
      return;
    entry.read.set(root, [...cards, ...found] as VerifiedEvent[]);
    rebuild();
  };
  const reread = (channel: string, entry: Synced, root: string) => {
    if (!entry.read.has(root)) entry.read.set(root, []);
    void readRoot(channel, entry, root).catch(() => {});
  };
  /** Reads each watched announcement's cards while a sync is down, and again
   * every `REREAD_MS`, so they neither freeze nor outlive an unfollow. */
  const recover = (channel: string, entry: Synced) => {
    // Reads stand in only while a sync is down; once both are back, their
    // hooks alone decide trust, so an unfollow they carry ends trust at once.
    if (!failed(entry)) {
      clearInterval(entry.refresh);
      entry.refresh = undefined;
      if (entry.read.size) {
        entry.read.clear();
        entry.generation++;
      }
      return;
    }
    for (const root of entry.roots.keys())
      if (!entry.read.has(root)) reread(channel, entry, root);
    entry.refresh ??= setInterval(() => {
      for (const root of entry.roots.keys()) reread(channel, entry, root);
    }, REREAD_MS);
  };
  /** Stops reading `root` once no card shows it. */
  const unwatchRoot = (entry: Synced, root: string) => {
    const shown = (entry.roots.get(root) ?? 1) - 1;
    if (shown) {
      entry.roots.set(root, shown);
      return;
    }
    entry.roots.delete(root);
    if (entry.read.delete(root)) rebuild();
  };
  const close = (held: Held | undefined) => {
    held?.stop();
    held?.view.dispose();
  };
  const release = (channel: string) => {
    const entry = synced.get(channel);
    if (!entry) return;
    clearTimeout(entry.timer);
    clearInterval(entry.refresh);
    close(entry.cards);
    close(entry.hooks);
    synced.delete(channel);
    rebuild();
  };
  const open = (channel: string) => {
    const created: Synced = {
      cards: undefined,
      hooks: undefined,
      readers: 0,
      roots: new Map(),
      read: new Map(),
      generation: 0,
    };
    const changed = () => {
      recover(channel, created);
      rebuild();
    };
    const sync = (type: string): Held | undefined => {
      try {
        const view = session.artifacts.sync({
          artifact: "current",
          kinds: [ARTIFACT_REVISION_KIND],
          "#h": [channel],
          "#type": [type],
        });
        return { view, stop: view.subscribe(changed) };
      } catch {
        return undefined;
      }
    };
    created.hooks = sync(HOOK_TYPE);
    created.cards = sync(PULL_TYPE);
    return created;
  };
  return {
    watch(channel, root) {
      let entry = synced.get(channel);
      if (!entry) {
        entry = open(channel);
        synced.set(channel, entry);
      }
      if (root) entry.roots.set(root, (entry.roots.get(root) ?? 0) + 1);
      recover(channel, entry);
      clearTimeout(entry.timer);
      entry.timer = undefined;
      entry.readers++;
      let released = false;
      const held = entry;
      return () => {
        if (released) return;
        released = true;
        if (root) unwatchRoot(held, root);
        if (--held.readers) return;
        held.timer = setTimeout(() => release(channel), SYNC_LINGER_MS);
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    byRoot: (id, author) => roots.get(rootKey(id, author)),
    dispose() {
      for (const channel of [...synced.keys()]) release(channel);
      listeners.clear();
    },
  };
}

export type PullSources = Readonly<{
  /** The selected community's store, or undefined while none is ready. */
  selected(): RelayPulls | undefined;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}>;

/** The pull requests of whichever community the app has selected, for the
 * cards. */
export function createPullSources(relay: RelayData): PullSources {
  const listeners = new Set<() => void>();
  const stores = new Map<RelaySession, { pulls: RelayPulls; stop(): void }>();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };
  const selected = () => {
    const snapshot = relay.snapshot();
    if (snapshot.status !== "ready") return undefined;
    let store = stores.get(snapshot.session);
    if (!store) {
      for (const [session, old] of stores) {
        old.stop();
        old.pulls.dispose();
        stores.delete(session);
      }
      const pulls = createRelayPulls(snapshot.session);
      store = { pulls, stop: pulls.subscribe(changed) };
      stores.set(snapshot.session, store);
    }
    return store.pulls;
  };
  return {
    selected,
    subscribe(listener) {
      listeners.add(listener);
      const stop = relay.subscribe(listener);
      return () => {
        listeners.delete(listener);
        stop();
      };
    },
    dispose() {
      for (const { pulls, stop } of stores.values()) {
        stop();
        pulls.dispose();
      }
      stores.clear();
      listeners.clear();
    },
  };
}
