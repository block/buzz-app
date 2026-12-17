import { useSyncExternalStore } from "react";

const key = "buzz.usage.show-composer-spend.v1";
const changed = "buzz-usage-composer-spend-changed";

/** Whether to show estimated spend in composers on this device. */
export function showComposerSpend(): boolean {
  try {
    return localStorage.getItem(key) !== "off";
  } catch {
    return true;
  }
}

export function setShowComposerSpend(enabled: boolean): void {
  localStorage.setItem(key, enabled ? "on" : "off");
  if (typeof window !== "undefined") window.dispatchEvent(new Event(changed));
}

export function subscribeComposerSpend(listener: () => void) {
  if (typeof window === "undefined") return () => {};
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

export function useShowComposerSpend() {
  return useSyncExternalStore(subscribeComposerSpend, showComposerSpend);
}
