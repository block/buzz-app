import { useSyncExternalStore } from "react";
import type { DeviceSetting } from "../../shared/device-settings";

const preferenceKey = "buzz-expand-details.v1";
const changedEvent = "buzz-expand-details-changed";
let unsavedPreference: ExpandDetails | undefined;

/** Which details messages open whole in the conversation instead of as their
 * brief behind Show more. Only `all` for now; narrower choices can join it. */
export type ExpandDetails = "none" | "all";

/** Device-local; read when a details message first renders. */
export function expandDetailsPreference(): ExpandDetails {
  if (unsavedPreference !== undefined) return unsavedPreference;
  try {
    return localStorage.getItem(preferenceKey) === "all" ? "all" : "none";
  } catch {
    return "none";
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
  const expand = useSyncExternalStore(subscribe, expandDetailsPreference);
  // Saving the same active choice changes recovery state, not its behavior.
  const unsaved = useSyncExternalStore(
    subscribe,
    () => unsavedPreference !== undefined,
  );
  return { expand, unsaved };
}
export function setExpandDetailsPreference(value: ExpandDetails): void {
  unsavedPreference = value;
  try {
    localStorage.setItem(preferenceKey, value);
    unsavedPreference = undefined;
  } catch {
    // Retain the active choice and its recovery state across settings remounts.
  }
  window.dispatchEvent(new Event(changedEvent));
}

/** Which details messages open whole, as a device setting. */
export const expandDetailsSetting: DeviceSetting = {
  key: "conversations.expand_long_messages",
  description:
    "Which long messages show whole in the conversation instead of as a brief with Show more: none or all.",
  schema: { type: "string", enum: ["none", "all"] },
  applies: "Messages shown after the change; ones on screen keep their state.",
  read: () => ({
    value: expandDetailsPreference(),
    unsaved:
      unsavedPreference === undefined
        ? null
        : "This choice is active, but could not be saved on this device.",
  }),
  write: (value) => setExpandDetailsPreference(value as ExpandDetails),
};
