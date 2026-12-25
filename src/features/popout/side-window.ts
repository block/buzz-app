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
