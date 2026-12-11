/** The sidebar sections shown in the side window, by section key, per community, kept on this device. */
const storageKey = (scope: string) => `buzz.side-window.sections:${scope}`;

type Listener = () => void;
const listeners = new Set<Listener>();
const cache = new Map<string, readonly string[]>();
const empty: readonly string[] = [];

function read(scope: string): readonly string[] {
  const cached = cache.get(scope);
  if (cached) return cached;
  let value: readonly string[] = empty;
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(storageKey(scope)) ?? "[]",
    );
    if (Array.isArray(saved))
      value = saved.filter((key): key is string => typeof key === "string");
  } catch {
    // Nothing saved, or storage is unavailable.
  }
  cache.set(scope, value);
  return value;
}

function write(scope: string, next: readonly string[]) {
  cache.set(scope, next);
  try {
    localStorage.setItem(storageKey(scope), JSON.stringify(next));
  } catch {
    // Kept for this session when storage is unavailable.
  }
  for (const listener of listeners) listener();
}

// The other window's changes arrive as storage events: read them again.
if (typeof window !== "undefined")
  window.addEventListener("storage", (event) => {
    if (!event.key?.startsWith("buzz.side-window.sections:")) return;
    cache.delete(event.key.slice("buzz.side-window.sections:".length));
    for (const listener of listeners) listener();
  });

/** Sections the side window can show: the conversation lists the main sidebar files channels into. */
export const sideWindowCapable = (key: string) =>
  key === "solo" ||
  key === "channels" ||
  key === "dms" ||
  key === "starred" ||
  key.startsWith("group:");

export const sideWindowSections = {
  snapshot: read,
  subscribe(listener: Listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  has: (scope: string, key: string) => read(scope).includes(key),
  add(scope: string, key: string) {
    const current = read(scope);
    if (!current.includes(key)) write(scope, [...current, key]);
  },
  remove(scope: string, key: string) {
    const current = read(scope);
    if (current.includes(key))
      write(
        scope,
        current.filter((entry) => entry !== key),
      );
  },
};

/** A new Solo chat started from a card in the side window, filed where its New was. */
export type SideWindowDraft = Readonly<{ project?: string; starred?: boolean }>;
export type SideWindowEntry = string | Readonly<{ draft: SideWindowDraft }>;
type Pick = Readonly<{ history: readonly SideWindowEntry[]; index: number }>;
const noPick: Pick = { history: [], index: -1 };
let pick: Pick = noPick;
let mount: HTMLElement | undefined;
const changed = () => {
  for (const listener of listeners) listener();
};
const sameEntry = (a: SideWindowEntry | undefined, b: SideWindowEntry) =>
  typeof a === "string" || typeof b === "string"
    ? a === b
    : !!a &&
      a.draft.project === b.draft.project &&
      a.draft.starred === b.draft.starred;
const push = (entry: SideWindowEntry) => {
  if (sameEntry(pick.history[pick.index], entry)) return;
  const history = [...pick.history.slice(0, pick.index + 1), entry];
  pick = { history, index: history.length - 1 };
  changed();
};

/** The side window's open conversation and the ones before and after it. */
export const sideWindowPick = {
  snapshot: () => pick,
  subscribe: sideWindowSections.subscribe,
  current: () => pick.history[pick.index],
  open: (id: string) => push(id),
  openDraft: (draft: SideWindowDraft) => push({ draft }),
  /** A started draft becomes its chat, so Back can't return to a sent draft. */
  replace(next: SideWindowEntry) {
    if (pick.index < 0) return push(next);
    const history = pick.history.map((entry, index) =>
      index === pick.index ? next : entry,
    );
    pick = { ...pick, history };
    changed();
  },
  go(step: -1 | 1) {
    const index = pick.index + step;
    if (index < 0 || index >= pick.history.length) return;
    pick = { ...pick, index };
    changed();
  },
  clear() {
    if (pick === noPick) return;
    pick = noPick;
    changed();
  },
};

/** Where the main sidebar renders the cards shown in the side window. */
export const sideWindowMount = {
  snapshot: () => mount,
  subscribe: sideWindowSections.subscribe,
  set(node: HTMLElement | null) {
    if ((node ?? undefined) === mount) return;
    mount = node ?? undefined;
    changed();
  },
};
