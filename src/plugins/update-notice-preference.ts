import { useSyncExternalStore } from "react";

/** How long a plugin's new update waits after that plugin's last automatic
 * notice before it shows in the top bar. Checks, the Plugins menu and Settings
 * are not throttled. */
export type UpdateNoticeInterval = "1h" | "2h" | "4h" | "1d";

const HOUR = 3_600_000;
export const updateNoticeIntervals: Readonly<
  Record<UpdateNoticeInterval, number>
> = { "1h": HOUR, "2h": 2 * HOUR, "4h": 4 * HOUR, "1d": 24 * HOUR };
const DEFAULT: UpdateNoticeInterval = "2h";
const intervalKey = "buzz-plugin-update-notices.v1";
const shownKey = "buzz-plugin-update-notice-shown-by-plugin.v1";
// One time for all plugins. Only written, so builds that read it still throttle.
const lastShownKey = "buzz-plugin-update-notice-shown.v1";
const targetsKey = "buzz-plugin-update-notice-targets.v1";
const changedEvent = "buzz-plugin-update-notices-changed";
// Kept when storage fails, so this window still throttles.
let unsavedInterval: UpdateNoticeInterval | undefined;
let unsavedShown: string | undefined;
let unsavedTargets: Readonly<Record<string, string>> | undefined;

const isInterval = (value: unknown): value is UpdateNoticeInterval =>
  typeof value === "string" && Object.hasOwn(updateNoticeIntervals, value);

export function updateNoticeInterval(): UpdateNoticeInterval {
  if (unsavedInterval) return unsavedInterval;
  try {
    const saved = localStorage.getItem(intervalKey);
    return isInterval(saved) ? saved : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

/** The saved notice times as stored text, so it can be compared by value. */
function savedNotices() {
  if (unsavedShown !== undefined) return unsavedShown;
  try {
    return localStorage.getItem(shownKey) ?? "";
  } catch {
    return "";
  }
}

/** When each plugin's last automatic notice appeared, in any window on this
 * device. */
function noticeTimes(): Readonly<Record<string, number>> {
  try {
    const saved: unknown = JSON.parse(savedNotices() || "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(
      Object.entries(saved).filter(
        (entry): entry is [string, number] => typeof entry[1] === "number",
      ),
    );
  } catch {
    return {};
  }
}

/** Milliseconds until a plugin's new notice may appear; 0 when it may appear
 * now. A saved time in the future (the clock moved back) doesn't hold it. */
export function updateNoticeWait(pluginId: string, now = Date.now()) {
  const shown = noticeTimes()[pluginId];
  const interval = updateNoticeIntervals[updateNoticeInterval()];
  if (shown === undefined || shown > now) return 0;
  return Math.max(0, shown + interval - now);
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function setUpdateNoticeInterval(value: UpdateNoticeInterval) {
  unsavedInterval = write(intervalKey, value) ? undefined : value;
  window.dispatchEvent(new Event(changedEvent));
}

/** Plugins whose notice is in the top bar, by the target it was shown for, so
 * a restart inside the interval keeps them there. */
export function shownUpdateTargets(): Readonly<Record<string, string>> {
  if (unsavedTargets) return unsavedTargets;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(targetsKey) ?? "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(
      Object.entries(saved).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

export function saveShownUpdateTargets(
  targets: Readonly<Record<string, string>>,
) {
  unsavedTargets = write(targetsKey, JSON.stringify(targets))
    ? undefined
    : targets;
}

export function recordUpdateNotice(
  pluginIds: readonly string[],
  at = Date.now(),
) {
  // A time older than the longest interval can't hold a notice any more.
  const kept = Object.entries(noticeTimes()).filter(
    ([, shown]) => at - shown < updateNoticeIntervals["1d"],
  );
  const next = JSON.stringify(
    Object.fromEntries([...kept, ...pluginIds.map((id) => [id, at])]),
  );
  unsavedShown = write(shownKey, next) ? undefined : next;
  write(lastShownKey, String(at));
  window.dispatchEvent(new Event(changedEvent));
}

function subscribe(listener: () => void) {
  const storage = (event: StorageEvent) => {
    if (
      event.key !== null &&
      event.key !== intervalKey &&
      event.key !== shownKey
    )
      return;
    unsavedInterval = undefined;
    unsavedShown = undefined;
    listener();
  };
  window.addEventListener(changedEvent, listener);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(changedEvent, listener);
    window.removeEventListener("storage", storage);
  };
}

export function useUpdateNoticeInterval() {
  return useSyncExternalStore(subscribe, updateNoticeInterval);
}

/** Changes when the interval or another window's notice moves a next one. */
export function useUpdateNoticeSchedule() {
  return useSyncExternalStore(
    subscribe,
    () => `${updateNoticeInterval()}:${savedNotices()}`,
  );
}
