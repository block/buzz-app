const STABLE = Symbol("stable array");

/** Freezes `items` in development and test builds. In production it returns
 * them unfrozen, and tags them as stable instead (a hidden own symbol
 * property, which costs less per array than a WeakSet entry on WebKit).
 * JavaScriptCore turns a frozen array into sparse array storage, so every
 * indexed read and iteration of it is several times slower, which adds up for
 * arrays rebuilt per message or per update. Keep the `readonly` type either
 * way; production enforces it by contract only.
 *
 * Use `Object.freeze` instead for arrays built once (module constants, shared
 * empty singletons) and for data that guards an integrity boundary, such as
 * the tags of an admitted event. */
export function freezeArray<T extends readonly unknown[]>(
  items: T,
): Readonly<T> {
  if (import.meta.env?.DEV) return Object.freeze(items);
  if (Object.isExtensible(items) && !Object.hasOwn(items, STABLE)) {
    // Not enumerable, so spread, Object.assign and deep equality never see it;
    // not configurable, so it cannot be removed or redefined.
    Object.defineProperty(items, STABLE, { value: true });
  }
  return items;
}

/** Whether `items` will never change: frozen, or published through
 * `freezeArray`. Caches keyed by array identity use this where they used
 * `Object.isFrozen`, which production arrays no longer satisfy. */
export function isStableArray(items: readonly unknown[]): boolean {
  return Object.isFrozen(items) || Object.hasOwn(items, STABLE);
}
