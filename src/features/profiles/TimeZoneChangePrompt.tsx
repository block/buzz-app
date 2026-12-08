import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Communities } from "../communities/service";
import { Button } from "../../shared/design-system/ui/Button";
import {
  ToastNotice,
  useToastNotification,
} from "../../shared/design-system/ui/Toast";
import { profileTimeZone, sameTimeZone } from "./local-time";
import { deviceTimeZone, updateTimeZone } from "./share-time-zone";
import { zoneLabel } from "./TimeZoneField";

// The device zone each profile's owner has already answered for, by profile.
// Shared by every window, so an answer in one closes the question in all.
const answeredKey = "buzz-time-zone-change-answered.v1";
const answeredEvent = "buzz-time-zone-change-answered";
// Held by the one window that shows the prompt.
const promptLock = "buzz-time-zone-change-prompt";
let unsaved: string | undefined;

function answeredSnapshot() {
  if (unsaved !== undefined) return unsaved;
  try {
    return localStorage.getItem(answeredKey) ?? "{}";
  } catch {
    return "{}";
  }
}
function parseAnswered(snapshot: string): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(snapshot);
    if (saved && typeof saved === "object" && !Array.isArray(saved))
      return Object.fromEntries(
        Object.entries(saved).filter(([, zone]) => typeof zone === "string"),
      );
  } catch {}
  return {};
}
function storeAnswered(answered: Record<string, string>) {
  unsaved = JSON.stringify(answered);
  try {
    localStorage.setItem(answeredKey, unsaved);
    unsaved = undefined;
  } catch {
    // Unsaved, the answer still holds in this window.
  }
  window.dispatchEvent(new Event(answeredEvent));
}
function subscribeAnswered(listener: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key !== answeredKey && event.key !== null) return;
    unsaved = undefined;
    listener();
  };
  window.addEventListener(answeredEvent, listener);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(answeredEvent, listener);
    window.removeEventListener("storage", storage);
  };
}
// The platform has no time zone change event; a device moves between zones
// while the app is closed, hidden or in the background.
function subscribeDevice(listener: () => void) {
  window.addEventListener("focus", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    window.removeEventListener("focus", listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

/** Asks whether the profile's shared time zone should follow this device once
 * the two differ. Either answer settles that device zone for this profile, so
 * it asks again only after the device moves to another zone. Nothing is asked
 * of a profile that shares no zone. */
export function TimeZoneChangePrompt({
  communities,
  profile,
  saved,
  inspect,
  publish,
}: {
  communities: Communities;
  /** The community and viewer whose profile this is. */
  profile: string;
  /** The profile's `tz`. */
  saved: string | undefined;
  inspect: Parameters<typeof updateTimeZone>[0]["inspect"];
  publish: Parameters<typeof updateTimeZone>[0]["publish"];
}) {
  const device = useSyncExternalStore(subscribeDevice, deviceTimeZone);
  const snapshot = useSyncExternalStore(subscribeAnswered, answeredSnapshot);
  const answered = useMemo(() => parseAnswered(snapshot), [snapshot]);
  const zone = profileTimeZone(saved);
  const asking =
    !!zone &&
    !!device &&
    !sameTimeZone(zone, device) &&
    answered[profile] !== device;
  // An answer lasts while the device stays in the zone it was given for.
  useEffect(() => {
    if (!device) return;
    const current = Object.entries(answered).filter(
      ([, answer]) => answer === device,
    );
    if (current.length !== Object.keys(answered).length)
      storeAnswered(Object.fromEntries(current));
  }, [answered, device]);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const controller = new AbortController();
    if (navigator.locks)
      navigator.locks
        .request(promptLock, { signal: controller.signal }, () => {
          if (controller.signal.aborted) return;
          setHeld(true);
          return new Promise<void>((release) =>
            controller.signal.addEventListener("abort", () => release()),
          );
        })
        // Aborted while another window was asking.
        .catch(() => {});
    else setHeld(true);
    return () => {
      controller.abort();
      setHeld(false);
    };
  }, [asking]);
  const [updating, setUpdating] = useState(false);
  const [failed, setFailed] = useState<string>();
  const notify = useToastNotification();
  if (!asking || !held || !device) return null;
  const answer = () =>
    storeAnswered({ ...parseAnswered(answeredSnapshot()), [profile]: device });
  return (
    <ToastNotice
      key={device}
      tone={failed === device ? "error" : "info"}
      title={`Your time zone changed to ${zoneLabel(device)}`}
      description={
        failed === device
          ? "Your profile couldn’t be updated. Try again, or choose the time zone in Settings."
          : "Update the time zone on your profile?"
      }
    >
      <Button
        size="sm"
        loading={updating}
        onClick={() => {
          setUpdating(true);
          setFailed(undefined);
          updateTimeZone({ communities, zone: device, inspect, publish })
            .then(
              (updated) => {
                answer();
                if (updated) notify("Time zone updated", "success");
              },
              () => setFailed(device),
            )
            .finally(() => setUpdating(false));
        }}
      >
        Update
      </Button>
      <Button size="sm" variant="ghost" disabled={updating} onClick={answer}>
        Not now
      </Button>
    </ToastNotice>
  );
}
