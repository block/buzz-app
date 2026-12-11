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

type Pick = Readonly<{ history: readonly string[]; index: number }>;
const noPick: Pick = { history: [], index: -1 };
let pick: Pick = noPick;
let mount: HTMLElement | undefined;
const changed = () => {
  for (const listener of listeners) listener();
};

/** The side window's open conversation and the ones before and after it. */
export const sideWindowPick = {
  snapshot: () => pick,
  subscribe: sideWindowSections.subscribe,
  current: () => pick.history[pick.index],
  open(id: string) {
    if (pick.history[pick.index] === id) return;
    const history = [...pick.history.slice(0, pick.index + 1), id];
    pick = { history, index: history.length - 1 };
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
