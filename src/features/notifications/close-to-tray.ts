import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { devicePreference } from "../messages/device-preference";
import { isApplePlatform } from "../shortcuts/format";

/** Device-local choice to keep Buzz running behind its tray icon when the
 * window closes. On by default, as closing already does on a Mac. */
export const closeToTrayPreference = devicePreference(
  "buzz-close-to-tray.v1",
  "buzz-close-to-tray-changed",
  true,
);

/** Only the Windows and Linux apps have a tray icon to close to. */
export const closeToTrayAvailable = () =>
  isTauri() && !isApplePlatform(globalThis.navigator?.platform ?? "");

// Whether the host failed to take the latest choice, so Settings can say so.
let refused = false;
const refusedListeners = new Set<() => void>();
function setRefused(next: boolean) {
  if (next === refused) return;
  refused = next;
  for (const listener of refusedListeners) listener();
}
function subscribeRefused(listener: () => void) {
  refusedListeners.add(listener);
  return () => void refusedListeners.delete(listener);
}
/** Whether closing the window may not do what was chosen. Setting the choice
 * again tells the host again. */
export function useCloseToTrayRefused() {
  return useSyncExternalStore(subscribeRefused, () => refused);
}

/** Tells the desktop host the choice now and whenever it changes. The host
 * keeps Buzz running until it hears otherwise. */
export function bindCloseToTray(
  apply: (enabled: boolean) => Promise<void> = (enabled) =>
    invoke("close_to_tray_set", { enabled }),
) {
  let latest = 0;
  const push = async () => {
    const id = ++latest;
    let failed = false;
    try {
      await apply(closeToTrayPreference.read());
    } catch (error) {
      failed = true;
      console.error("Could not apply the close-to-tray choice", error);
    }
    // A later choice has its own answer.
    if (id === latest) setRefused(failed);
  };
  void push();
  // Hosts without a window (Node tests) have no later change to follow.
  if (typeof window === "undefined") return () => {};
  const stop = closeToTrayPreference.subscribe(() => void push());
  return () => {
    stop();
    latest++;
    setRefused(false);
  };
}
