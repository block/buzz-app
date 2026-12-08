import { useSyncExternalStore } from "react";

const preferenceKey = "buzz-time-zone-change-prompt.v1";
const changedEvent = "buzz-time-zone-change-prompt-changed";
const preferences = ["ask", "always", "never"] as const;
export type TimeZonePromptPreference = (typeof preferences)[number];
let unsavedPreference: TimeZonePromptPreference | undefined;

/** Device-local choice for when this device's time zone no longer matches the
 * one a profile shares: be asked (unless chosen otherwise), have the profile
 * updated without being asked, or neither. */
export function timeZonePromptPreference(): TimeZonePromptPreference {
  if (unsavedPreference) return unsavedPreference;
  try {
    const saved = localStorage.getItem(preferenceKey);
    return preferences.find((preference) => preference === saved) ?? "ask";
  } catch {
    return "ask";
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
export function setTimeZonePromptPreference(
  preference: TimeZonePromptPreference,
): void {
  unsavedPreference = preference;
  try {
    localStorage.setItem(preferenceKey, preference);
    unsavedPreference = undefined;
  } catch {
    // Unsaved, the choice still holds in this window.
  }
  window.dispatchEvent(new Event(changedEvent));
}
