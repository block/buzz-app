import { useSyncExternalStore } from "react";

const preferenceKey = "buzz-time-zone-change-prompt.v1";
const changedEvent = "buzz-time-zone-change-prompt-changed";
let unsavedPreference: boolean | undefined;

/** Device-local choice to be asked when this device's time zone no longer
 * matches the one a profile shares; on unless turned off. */
export function timeZonePromptPreference(): boolean {
  if (unsavedPreference !== undefined) return unsavedPreference;
  try {
    return localStorage.getItem(preferenceKey) !== "off";
  } catch {
    return true;
  }
}
function subscribe(listener: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key !== preferenceKey && event.key !== null) return;
    unsavedPreference = undefined;
    listener();
  };
  window.addEventListener(changedEvent, listener);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(changedEvent, listener);
    window.removeEventListener("storage", storage);
  };
}
export const useTimeZonePromptPreference = () =>
  useSyncExternalStore(subscribe, timeZonePromptPreference);
export function setTimeZonePromptPreference(enabled: boolean): void {
  unsavedPreference = enabled;
  try {
    localStorage.setItem(preferenceKey, enabled ? "on" : "off");
    unsavedPreference = undefined;
  } catch {
    // Unsaved, the choice still holds in this window.
  }
  window.dispatchEvent(new Event(changedEvent));
}
