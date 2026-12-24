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

/** Tells the desktop host the choice now and whenever it changes. The host
 * keeps Buzz running until it hears otherwise. */
export function bindCloseToTray(
  apply: (enabled: boolean) => Promise<void> = (enabled) =>
    invoke("close_to_tray_set", { enabled }),
) {
  const push = () =>
    void (async () => apply(closeToTrayPreference.read()))().catch(
      (error: unknown) =>
        console.error("Could not apply the close-to-tray choice", error),
    );
  push();
  // Hosts without a window (Node tests) have no later change to follow.
  if (typeof window === "undefined") return () => {};
  return closeToTrayPreference.subscribe(push);
}
