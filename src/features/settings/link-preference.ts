import { useSyncExternalStore } from "react";

/** Default-on, device-local link routing. Failed writes leave routing unchanged. */
export function createLinkPreference(key: string, changed: string) {
  function read(): boolean {
    try {
      return localStorage.getItem(key) !== "off";
    } catch {
      return true;
    }
  }

  function set(enabled: boolean): void {
    localStorage.setItem(key, enabled ? "on" : "off");
    if (typeof window !== "undefined") window.dispatchEvent(new Event(changed));
  }

  function subscribe(listener: () => void) {
    const storage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) listener();
    };
    window.addEventListener(changed, listener);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener(changed, listener);
      window.removeEventListener("storage", storage);
    };
  }

  function usePreference() {
    return useSyncExternalStore(subscribe, read);
  }

  return { read, set, usePreference };
}

export type LinkPreference = ReturnType<typeof createLinkPreference>;
