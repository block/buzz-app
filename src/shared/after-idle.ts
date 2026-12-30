/** Run `callback` once the main thread is idle: within 500ms, or after 50ms
 * without idle callbacks. Returns a cancel. */
export function afterIdle(callback: () => void) {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(callback, { timeout: 500 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(callback, 50);
  return () => clearTimeout(id);
}
