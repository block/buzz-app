/** The plugin whose shortcut the user is running right now, from a trusted
 * key press with a modifier, while its `run()` is on the stack. Host APIs
 * that want the user's say-so can spend it, once per press. Plugins are
 * unsandboxed, so this is consent, not a security boundary. */
let current: { pluginId: string; spent: boolean } | undefined;

export function withShortcutGesture<T>(
  pluginId: string | undefined,
  run: () => T,
): T {
  const previous = current;
  current = pluginId ? { pluginId, spent: false } : undefined;
  try {
    return run();
  } finally {
    current = previous;
  }
}

/** Whether that plugin's own shortcut is running now, from a press not yet spent. */
export function holdsShortcutGesture(pluginId: string): boolean {
  return !!current && !current.spent && current.pluginId === pluginId;
}

/** True once per key press, during that plugin's own shortcut. */
export function spendShortcutGesture(pluginId: string): boolean {
  if (!current || current.spent || current.pluginId !== pluginId) return false;
  current.spent = true;
  return true;
}
