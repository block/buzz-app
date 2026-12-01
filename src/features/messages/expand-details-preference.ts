import { useSyncExternalStore } from "react";
import type { DeviceSetting } from "../../shared/device-settings";

const preferenceKey = "buzz-expand-details.v1";
const changedEvent = "buzz-expand-details-changed";
let unsavedPreference: boolean | undefined;

/** Device-local choice to show details messages whole in the conversation
 * instead of as their brief behind Show more. */
export function expandDetailsPreference(): boolean {
  if (unsavedPreference !== undefined) return unsavedPreference;
  try {
    return localStorage.getItem(preferenceKey) === "on";
  } catch {
    return false;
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
export function useExpandDetailsPreference() {
  const enabled = useSyncExternalStore(subscribe, expandDetailsPreference);
  // Saving the same active choice changes recovery state, not its behavior.
  const unsaved = useSyncExternalStore(
    subscribe,
    () => unsavedPreference !== undefined,
  );
  return { enabled, unsaved };
}
export function setExpandDetailsPreference(enabled: boolean): void {
  unsavedPreference = enabled;
  try {
    localStorage.setItem(preferenceKey, enabled ? "on" : "off");
    unsavedPreference = undefined;
  } catch {
    // Retain the active choice and its recovery state across settings remounts.
  }
  window.dispatchEvent(new Event(changedEvent));
}

/** Showing details messages whole, as a device setting. */
export const expandDetailsSetting: DeviceSetting = {
  key: "conversations.expand_long_messages",
  description:
    "Shows long messages whole in the conversation instead of as a brief with Show more.",
  schema: { type: "boolean" },
  read: () => ({
    value: expandDetailsPreference(),
    unsaved:
      unsavedPreference === undefined
        ? null
        : "This choice is active, but could not be saved on this device.",
  }),
  write: (value) => setExpandDetailsPreference(value as boolean),
};
