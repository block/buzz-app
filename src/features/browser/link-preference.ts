import { useSyncExternalStore } from "react";
import type { DeviceSetting } from "../../shared/device-settings";

const preferenceKey = "buzz.links.open-in-browser.v1";
const changedEvent = "buzz-links-open-in-browser-changed";
let unsavedPreference: boolean | undefined;

/** Device-local choice to open web links a plugin would show in a panel,
 * such as GitHub pages and apps, in the default browser instead. */
export function openLinksInBrowser(): boolean {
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
export function useOpenLinksInBrowser() {
  const enabled = useSyncExternalStore(subscribe, openLinksInBrowser);
  const unsaved = useSyncExternalStore(
    subscribe,
    () => unsavedPreference !== undefined,
  );
  return { enabled, unsaved };
}
export function setOpenLinksInBrowser(enabled: boolean): void {
  unsavedPreference = enabled;
  try {
    localStorage.setItem(preferenceKey, enabled ? "on" : "off");
    unsavedPreference = undefined;
  } catch {
    // Retain the active choice and its recovery state across settings remounts.
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(changedEvent));
}

export const openLinksInBrowserSetting = {
  key: "links.open_in_browser",
  description:
    "Open web links, such as GitHub pages and apps, in your default browser instead of a panel in Buzz.",
  schema: { type: "boolean" },
  applies: "Buzz message links still open in Buzz.",
  read: () => ({
    value: openLinksInBrowser(),
    unsaved:
      unsavedPreference === undefined
        ? null
        : "This choice is active, but could not be saved on this device.",
  }),
  write: (value) => setOpenLinksInBrowser(value as boolean),
  subscribe,
} as const satisfies DeviceSetting;
