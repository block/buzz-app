import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Communities } from "../communities/service";
import { Button } from "../../shared/design-system/ui/Button";
import {
  ToastNotice,
  useToastNotification,
} from "../../shared/design-system/ui/Toast";
import { profileTimeZone, sameTimeZone } from "./local-time";
import {
  answerTimeZone,
  forgetTimeZoneAnswer,
  deviceTimeZone,
  subscribeTimeZoneAnswer,
  timeZoneAnswer,
  updateTimeZone,
} from "./share-time-zone";
import { useTimeZonePromptPreference } from "./time-zone-prompt-preference";
import { zoneLabel } from "./TimeZoneField";

// Held by the one window that asks.
const promptLock = "buzz-time-zone-change-prompt";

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
 * the two differ. Either answer settles that device zone for
 * this profile, so it asks again only after the device moves to another zone.
 * Nothing is asked of a profile that shares no zone, or once the question is
 * turned off in Settings. */
export function TimeZoneChangePrompt({
  communities,
  scope,
  saved,
  hidden,
  inspect,
  publish,
}: {
  communities: Communities;
  /** The community and viewer whose profile this is, as a relay partition. */
  scope: string;
  /** The profile's `tz`. */
  saved: string | undefined;
  /** Keeps the question out of sight and leaves it to another window. */
  hidden: boolean;
  inspect: Parameters<typeof updateTimeZone>[0]["inspect"];
  publish: Parameters<typeof updateTimeZone>[0]["publish"];
}) {
  const device = useSyncExternalStore(subscribeDevice, deviceTimeZone);
  const answered = useSyncExternalStore(
    useCallback(
      (listener: () => void) => subscribeTimeZoneAnswer(scope, listener),
      [scope],
    ),
    () => timeZoneAnswer(scope),
  );
  const zone = profileTimeZone(saved);
  const asking =
    useTimeZonePromptPreference() &&
    !!zone &&
    !!device &&
    answered !== device &&
    !sameTimeZone(zone, device);
  // An answer lasts while the device stays in the zone it was given for.
  useEffect(() => {
    if (!device || !answered || answered === device) return;
    try {
      forgetTimeZoneAnswer(scope);
    } catch {
      // Still kept, it no longer matches the device, so it quiets nothing.
    }
  }, [scope, answered, device]);
  // A window out of sight leaves the question to one in use.
  const away =
    useSyncExternalStore(
      subscribeDevice,
      () => document.visibilityState === "hidden",
    ) || hidden;
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!asking || away) return;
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
  }, [asking, away]);
  const [updating, setUpdating] = useState(false);
  const [failed, setFailed] = useState<string>();
  const notify = useToastNotification();
  if (!asking || !held || !zone || !device || away) return null;
  return (
    <ToastNotice
      key={device}
      tone={failed === device ? "error" : "info"}
      title={`This computer’s time zone is ${zoneLabel(device)}`}
      description={
        failed === device
          ? "Your profile couldn’t be updated. Try again, or choose the time zone in Settings."
          : `Your profile shows ${zoneLabel(zone)}. Update it?`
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
                answerTimeZone(scope, device);
                if (updated) notify("Time zone updated", "success");
              },
              () => setFailed(device),
            )
            .finally(() => setUpdating(false));
        }}
      >
        Update
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={updating}
        onClick={() => answerTimeZone(scope, device)}
      >
        Not now
      </Button>
    </ToastNotice>
  );
}
