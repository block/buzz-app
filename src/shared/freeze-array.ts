/** Freezes `items` in development and test builds, and returns it unchanged in
 * production. JavaScriptCore turns a frozen array into sparse array storage,
 * so every indexed read and iteration of it is several times slower, which
 * adds up for arrays rebuilt per message or per update. Keep the `readonly`
 * type either way. */
export function freezeArray<T extends readonly unknown[]>(
  items: T,
): Readonly<T> {
  return import.meta.env?.DEV ? Object.freeze(items) : items;
}
