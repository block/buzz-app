const STORAGE_KEY = "buzz-docs-load-external-images.v1";
const AGENT_ACCESS_KEY = "buzz-docs-agent-reads.v1";

type PreferenceSnapshot = Readonly<{ on: boolean; error?: string }>;

/** A switch saved on this device. A value that can't be read or saved is off,
 * so a failure never leaves images loading or agents gaining access. */
function createDevicePreference(
  key: string,
  unset: boolean,
  messages: { read: string; save: string },
  host = typeof window === "undefined" ? undefined : window,
) {
  let current: PreferenceSnapshot = { on: unset };
  const listeners = new Set<() => void>();
  const publish = (next: PreferenceSnapshot) => {
    if (current.on === next.on && current.error === next.error) return;
    current = next;
    for (const listener of listeners) listener();
  };
  const restore = () => {
    try {
      const saved = host?.localStorage.getItem(key);
      publish({
        on: saved === null || saved === undefined ? unset : saved === "on",
      });
    } catch {
      publish({ on: false, error: messages.read });
    }
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) restore();
  };
  restore();
  host?.addEventListener("storage", onStorage);
  return {
    snapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(on: boolean) {
      try {
        if (!host) throw new Error("No browser storage");
        host.localStorage.setItem(key, on ? "on" : "off");
      } catch {
        publish({ on: false, error: messages.save });
        return false;
      }
      publish({ on });
      return true;
    },
    dispose() {
      host?.removeEventListener("storage", onStorage);
      listeners.clear();
    },
  };
}
export type DevicePreference = ReturnType<typeof createDevicePreference>;

export function createImagePreference(
  host = typeof window === "undefined" ? undefined : window,
) {
  const preference = createDevicePreference(
    STORAGE_KEY,
    false,
    {
      read: "Docs couldn’t read your image preference on this device.",
      save: "Docs couldn’t save your image preference on this device.",
    },
    host,
  );
  let inner: PreferenceSnapshot | undefined;
  let mapped: Readonly<{ loadExternal: boolean; error?: string }> = {
    loadExternal: false,
  };
  return {
    ...preference,
    snapshot() {
      const next = preference.snapshot();
      if (next !== inner) {
        inner = next;
        mapped = {
          loadExternal: next.on,
          ...(next.error ? { error: next.error } : {}),
        };
      }
      return mapped;
    },
    set: (loadExternal: boolean) => preference.set(loadExternal),
  };
}

export type ImagePreference = ReturnType<typeof createImagePreference>;

/** Whether your Bestie gets read access to docs you create. On until you
 * turn it off on this device. */
export const createAgentAccessPreference = (
  host = typeof window === "undefined" ? undefined : window,
) =>
  createDevicePreference(
    AGENT_ACCESS_KEY,
    true,
    {
      read: "Docs couldn’t read your agent access preference on this device.",
      save: "Docs couldn’t save this on this device, so it may turn back on after a restart.",
    },
    host,
  );
export type AgentAccessPreference = ReturnType<
  typeof createAgentAccessPreference
>;
