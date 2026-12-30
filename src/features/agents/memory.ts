/** Owner-view NIP-AE snapshot from a purpose-bound key-owning host. */
import { readBoundedText } from "../relay/read-bounded-text.ts";
import { retryRead } from "../relay/read-retry.ts";
import { freezeArray } from "../../shared/freeze-array.ts";
import { abortable } from "../../shared/abortable.ts";
/** Budgets of the development broker's single memory query. */
export const MEMORY_EVENT_LIMIT = 256;
export const MEMORY_WIRE_BYTES = 2 * 1024 * 1024;
export const MEMORY_TEXT_BYTES = 1024 * 1024;
/** Budgets of a listing from any host; the native host pages past the broker's
 * single query, up to the same caps. */
const LISTING_ENTRIES = 4096;
const LISTING_TEXT_BYTES = 8 * 1024 * 1024;
export interface MemoryEntry {
  slug: string;
  body: string;
  eventId: string;
  createdAt: number;
}
export interface MemoryListing {
  entries: readonly MemoryEntry[];
  /** Deleted entries' tombstones, which a write recreating one must follow. */
  deleted?: readonly Readonly<{ slug: string; createdAt: number }>[];
  partial: boolean;
}
/** Reads every entry, or only entry `slug` when given. With `onPage`, a
 * reader may report the entries each page adds or changes as it lands.
 * `strong` reads from the writer, for a check before or after a write. */
export type MemoryReader = (
  agent: string,
  signal: AbortSignal,
  slug?: string,
  onPage?: (page: MemoryListing) => void,
  strong?: boolean,
) => Promise<MemoryListing>;
export type MemorySnapshot = Readonly<{
  /** `loading` may carry the entries read so far. */
  status:
    | "idle"
    | "blocked"
    | "loading"
    | "ready"
    | "error"
    | "denied"
    | "unavailable";
  listing?: MemoryListing;
}>;
export function memoryAgent(agent: unknown, viewer: string): agent is string {
  return (
    typeof agent === "string" &&
    /^[0-9a-f]{64}$/.test(agent) &&
    agent !== viewer
  );
}
/** NIP-AE address grammar, shared by host evidence and renderer DTO validation. */
export function memorySlug(slug: unknown): slug is string {
  return (
    typeof slug === "string" &&
    slug.length <= 255 &&
    (slug === "core" ||
      /^mem\/[a-z0-9][a-z0-9_-]{0,63}(\/[a-z0-9][a-z0-9_-]{0,63})*$/.test(slug))
  );
}
/** Bound bytes before parsing ciphertext or plaintext responses. */
export function memoryResponseText(response: Response): Promise<string> {
  return readBoundedText(response, MEMORY_WIRE_BYTES, {
    missing: "Memory response missing",
    tooLarge: "Memory response exceeds budget",
  });
}

/** An entry's share of a listing's text budget. */
function entryBytes(entry: MemoryEntry) {
  const { slug, body, eventId, createdAt } = entry;
  return new TextEncoder().encode(
    JSON.stringify({ slug, body, eventId, createdAt }),
  ).length;
}
/** Every live owner's kept listings, so a community switch can forget them
 * all. An owner leaves when it is disposed. */
const owners = new Set<() => void>();
/** Forgets every kept listing, fencing reads still in flight from keeping
 * theirs. Sessions, views and runtime reads carry on. */
export function forgetMemoryListings() {
  for (const forget of owners) forget();
}
/** Forgets kept listings whenever the selected community changes: a retained
 * session keeps its owner, but its listings must not outlive the selection. */
export function forgetMemoryListingsOnSelection(communities: {
  snapshot(): { selected: string | null };
  subscribe(listener: () => void): () => void;
}) {
  let selected = communities.snapshot().selected;
  return communities.subscribe(() => {
    const next = communities.snapshot().selected;
    if (next === selected) return;
    selected = next;
    forgetMemoryListings();
  });
}
/** Validate the host DTO before retaining plaintext, including aggregate size. */
export function memoryListing(input: unknown): MemoryListing {
  const value = input as MemoryListing | null;
  if (
    !value ||
    typeof value.partial !== "boolean" ||
    !Array.isArray(value.entries) ||
    value.entries.length > LISTING_ENTRIES ||
    !Array.isArray(value.deleted ?? []) ||
    (value.deleted?.length ?? 0) > LISTING_ENTRIES
  )
    throw new Error("Invalid memory listing");
  const slugs = new Set<string>();
  let bytes = 0;
  const entries = value.entries.map((entry) => {
    if (
      !entry ||
      !memorySlug(entry.slug) ||
      typeof entry.body !== "string" ||
      !/^[0-9a-f]{64}$/.test(entry.eventId) ||
      !Number.isSafeInteger(entry.createdAt) ||
      entry.createdAt < 0 ||
      slugs.has(entry.slug)
    )
      throw new Error("Invalid memory entry");
    slugs.add(entry.slug);
    const copy = {
      slug: entry.slug,
      body: entry.body,
      eventId: entry.eventId,
      createdAt: entry.createdAt,
    };
    bytes += entryBytes(copy);
    if (bytes > LISTING_TEXT_BYTES)
      throw new Error("Memory listing exceeds budget");
    return Object.freeze(copy);
  });
  const deleted = (value.deleted ?? []).map((entry) => {
    if (
      !entry ||
      !memorySlug(entry.slug) ||
      !Number.isSafeInteger(entry.createdAt) ||
      entry.createdAt < 0 ||
      slugs.has(entry.slug)
    )
      throw new Error("Invalid memory entry");
    slugs.add(entry.slug);
    return Object.freeze({ slug: entry.slug, createdAt: entry.createdAt });
  });
  return Object.freeze({
    entries: freezeArray(entries.sort((a, b) => a.slug.localeCompare(b.slug))),
    ...(deleted.length ? { deleted: freezeArray(deleted) } : {}),
    partial: value.partial,
  });
}

/** Merges each streamed page into one listing: a page names its slugs' newest
 * heads, so a later page's entry replaces an earlier one. `cached` entries
 * only fill in until fresh ones arrive; they give way, oldest first, to keep
 * the listing within budget. Each entry is measured once. */
export function mergePage(cached: MemoryListing | undefined) {
  const stale = new Map(
    [...(cached?.entries ?? [])]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((entry) => [entry.slug, entry]),
  );
  const fresh = new Map<string, MemoryEntry>();
  const sizes = new Map<string, number>();
  let bytes = 0;
  for (const entry of stale.values()) {
    const size = entryBytes(entry);
    sizes.set(entry.slug, size);
    bytes += size;
  }
  const drop = (slug: string) => {
    bytes -= sizes.get(slug) ?? 0;
    sizes.delete(slug);
    stale.delete(slug);
    fresh.delete(slug);
  };
  return (page: MemoryListing): MemoryListing => {
    for (const entry of page.entries) {
      drop(entry.slug);
      const size = entryBytes(entry);
      fresh.set(entry.slug, entry);
      sizes.set(entry.slug, size);
      bytes += size;
    }
    for (const entry of page.deleted ?? []) drop(entry.slug);
    for (const slug of stale.keys()) {
      if (
        fresh.size + stale.size <= LISTING_ENTRIES &&
        bytes <= LISTING_TEXT_BYTES
      )
        break;
      drop(slug);
    }
    return Object.freeze({
      entries: freezeArray(
        [...fresh.values(), ...stale.values()].sort((a, b) =>
          a.slug.localeCompare(b.slug),
        ),
      ),
      partial: true,
    });
  };
}

/** How long a closed view's last listing stays in memory, so reopening it
 * shows that listing at once while it reads again. Never stored anywhere. */
export const MEMORY_CACHE_MS = 30_000;

/** How long a runtime read may wait for its turn, and how long it may then
 * take. A caller's own limit must cover both, or waiting uses up its read. */
export const MEMORY_WAIT_MS = 20_000;
export const MEMORY_READ_MS = 10_000;
/** The most runtime reads of each kind a session runs at once. A listing is
 * one relay request a page of a whole memory, so fewer of them run together. */
const ENTRY_READS = 4;
const LISTING_READS = 2;

/** Runs at most `width` reads at once; the rest start in the order they came.
 * One whose `signal` aborts, or that waits `MEMORY_WAIT_MS`, never starts. */
function lane(width: number) {
  const waiting = new Set<() => void>();
  let running = 0;
  /** Hands a finished read's place to the next one. */
  const release = () => {
    const [next] = waiting;
    if (!next) running--;
    else {
      waiting.delete(next);
      next();
    }
  };
  return async <T>(signal: AbortSignal, read: () => Promise<T>) => {
    signal.throwIfAborted();
    if (running < width) running++;
    else {
      let start = () => {};
      const turn = new Promise<void>((resolve) => {
        start = resolve;
        waiting.add(start);
      });
      try {
        await abortable(
          turn,
          AbortSignal.any([signal, AbortSignal.timeout(MEMORY_WAIT_MS)]),
        );
      } catch (error) {
        // A place handed over just as it stopped waiting goes to the next.
        if (!waiting.delete(start)) release();
        throw error;
      }
    }
    try {
      return await read();
    } finally {
      release();
    }
  };
}

/** Each mounted consumer owns a view; session retirement revokes every view
 * and drops the listings kept for reopening. */
export function createAgentMemories(
  source: MemoryReader | undefined,
  viewer: string,
  available: () => boolean,
  notify = (listener: () => void) => listener(),
) {
  const views = new Set<ReturnType<typeof open>>();
  const reads = new Set<AbortController>();
  let closed = false;
  let generation = 0;
  const entryReads = lane(ENTRY_READS);
  const listingReads = lane(LISTING_READS);
  /** Each agent's last complete read; released `MEMORY_CACHE_MS` after its
   * view closes, unless one opens again first. */
  const kept = new Map<
    string,
    {
      listing: MemoryListing;
      release?: ReturnType<typeof setTimeout> | undefined;
    }
  >();
  let keeping = 0;
  const forget = () => {
    keeping++;
    for (const entry of kept.values()) clearTimeout(entry.release);
    kept.clear();
  };
  owners.add(forget);
  function open(agent: string) {
    if (closed || views.size >= 4) throw new Error("Memory views unavailable");
    const eligible = memoryAgent(agent, viewer);
    const cached = kept.get(agent);
    if (cached) {
      clearTimeout(cached.release);
      cached.release = undefined;
    }
    let disposed = false;
    let controller: AbortController | undefined;
    let snapshot: MemorySnapshot = {
      status: source && eligible ? "idle" : "unavailable",
    };
    const listeners = new Set<() => void>();
    const publish = (next: MemorySnapshot) => {
      snapshot = Object.freeze(next);
      for (const listener of listeners) notify(listener);
    };
    const clear = () => {
      controller?.abort();
      controller = undefined;
      publish({
        status:
          disposed || closed || !source || !eligible ? "unavailable" : "idle",
      });
    };
    const view = {
      snapshot: () => snapshot,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      async refresh() {
        if (disposed || closed || !source || !eligible || controller) return;
        if (!available()) {
          publish({ status: "blocked" });
          return;
        }
        const owned = new AbortController();
        controller = owned;
        const admitted = keeping;
        // What the view shows, a failed read's included, fills in until
        // fresh entries arrive.
        const cached = snapshot.listing ?? kept.get(agent)?.listing;
        publish(
          cached
            ? { status: "loading", listing: cached }
            : { status: "loading" },
        );
        try {
          owned.signal.throwIfAborted();
          const signal = owned.signal;
          const listing = memoryListing(
            await retryRead(async (signal) => {
              // Each attempt starts its own listing and takes pages only until
              // it settles: a source may deliver a page after its answer (Tauri
              // sends a large channel message in a second round trip), and
              // that page must not turn a finished read back into loading.
              const merge = mergePage(cached);
              let open = true;
              try {
                return await source(agent, signal, undefined, (page) => {
                  if (!open || signal.aborted || !available()) return;
                  publish({ status: "loading", listing: merge(page) });
                });
              } finally {
                open = false;
              }
            }, signal),
          );
          signal.throwIfAborted();
          if (admitted === keeping && available()) kept.set(agent, { listing });
          if (!owned.signal.aborted)
            publish(
              available()
                ? { status: "ready", listing }
                : { status: "blocked" },
            );
        } catch (error) {
          // A failed refresh keeps what it showed, beside Retry; denial
          // clears it and its kept listing, fencing reads still in flight.
          // Invalidation and retirement abort, publishing nothing.
          const denied =
            error instanceof Error && error.name === "MemoryDenied";
          if (denied) {
            keeping++;
            clearTimeout(kept.get(agent)?.release);
            kept.delete(agent);
          }
          if (!owned.signal.aborted)
            publish(
              denied
                ? { status: "denied" }
                : snapshot.listing && available()
                  ? { status: "error", listing: snapshot.listing }
                  : { status: "error" },
            );
        } finally {
          if (controller === owned) controller = undefined;
        }
      },
      clear,
      dispose() {
        disposed = true;
        clear();
        listeners.clear();
        views.delete(view);
        const entry = kept.get(agent);
        if (entry && !entry.release)
          entry.release = setTimeout(() => {
            if (kept.get(agent) === entry) kept.delete(agent);
          }, MEMORY_CACHE_MS);
      },
    };
    views.add(view);
    return view;
  }
  /** Runtime reads do not consume mounted-view capacity. A session runs only a
   * few at once, so bursts across agents stay bounded. Full listings page a
   * whole memory and can take seconds, so one-entry reads don't wait behind
   * them. */
  async function read(
    agent: string,
    signal: AbortSignal,
    slug?: string,
    strong?: boolean,
  ) {
    const admitted = generation;
    /** The host's reader, while this read can still be served. */
    const serving = () => {
      if (
        admitted !== generation ||
        closed ||
        !source ||
        !memoryAgent(agent, viewer) ||
        (slug !== undefined && !memorySlug(slug)) ||
        !available()
      )
        throw new Error("Memory read unavailable");
      return source;
    };
    // Refused at once, and again when its turn comes.
    serving();
    // Held from the start, so retirement also ends a read still waiting.
    const controller = new AbortController();
    reads.add(controller);
    const lifetime = AbortSignal.any([signal, controller.signal]);
    const lane = slug === undefined ? listingReads : entryReads;
    return lane(lifetime, async () => {
      lifetime.throwIfAborted();
      const host = serving();
      const combined = AbortSignal.any([
        lifetime,
        AbortSignal.timeout(MEMORY_READ_MS),
      ]);
      const listing = memoryListing(
        await host(agent, combined, slug, undefined, strong),
      );
      combined.throwIfAborted();
      if (admitted !== generation || !available())
        throw new Error("Memory read unavailable");
      // A source may answer a one-entry read with more.
      return slug === undefined
        ? listing
        : Object.freeze({
            ...listing,
            entries: freezeArray(
              listing.entries.filter((entry) => entry.slug === slug),
            ),
          });
    }).finally(() => reads.delete(controller));
  }
  return {
    capability: Object.freeze({ open, read }),
    clear() {
      generation++;
      forget();
      for (const controller of reads) controller.abort();
      for (const view of views) view.clear();
    },
    dispose() {
      closed = true;
      generation++;
      forget();
      owners.delete(forget);
      for (const controller of reads) controller.abort();
      for (const view of views) view.dispose();
    },
  };
}
