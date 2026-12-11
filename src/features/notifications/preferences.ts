import {
  DEFAULT_CATEGORY_SOUNDS,
  isSoundName,
  type CategorySounds,
  type SoundName,
} from "./sound";

/** Desired account-local policy is separate from system permission. */
export const NOTIFICATION_CATEGORIES = [
  "mention",
  "direct",
  "thread",
  "agent",
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];
/** A sender choice kept with the category choices: off silences message alerts
 * (mentions, direct messages, thread replies) from the viewer's own agents.
 * Other people's agents never alert, so they have no choice. */
export const OWN_AGENT_MESSAGES = "own-agent-messages";
export type NotificationPreferences = Readonly<{
  enabled: boolean;
  notifyWhileViewing: boolean;
  sound: boolean;
  sounds: CategorySounds;
  categories: Readonly<Record<string, boolean>>;
  /** Unix seconds when a pause ends. Alerts stay held until then whatever
   * else is chosen; absent when not paused. */
  pausedUntil?: number;
  /** The pause could not be read, so whether one runs is unknown and alerts
   * are held until it can be read. */
  pauseUnreadable?: true;
}>;
/** A change to some choices; `pausedUntil: undefined` ends a pause. */
export type NotificationPreferencesPatch = Partial<
  Omit<NotificationPreferences, "pausedUntil" | "pauseUnreadable">
> & { pausedUntil?: number | undefined };
/** Whether these choices let a `category` alert at `now`: on, not paused,
 * and the category not switched off. Every path that alerts asks this. */
export const allowsAlerts = (
  preferences: Pick<
    NotificationPreferences,
    "enabled" | "categories" | "pausedUntil" | "pauseUnreadable"
  >,
  category: string,
  now = Date.now(),
) =>
  preferences.enabled &&
  !isPaused(preferences, now) &&
  preferences.categories[category] !== false;
/** The furthest ahead a pause may end, for people and agents alike. */
export const PAUSE_MAX_DAYS = 366;
/** The latest moment, in Unix seconds, a pause started at `now` may end. */
export const pauseCeiling = (now = Date.now()) =>
  Math.floor(now / 1000) + PAUSE_MAX_DAYS * 86_400;
export type PauseState =
  | { kind: "unknown" }
  | { kind: "until"; until: number }
  | { kind: "none" };
/** The one reading of a pause at `now`, which delivery, the snapshot and
 * agents all ask, so a late wake timer can't hold alerts past the end.
 * A pause that could not be read is unknown, and holds alerts. */
export function pauseState(
  preferences: Pick<NotificationPreferences, "pausedUntil" | "pauseUnreadable">,
  now = Date.now(),
): PauseState {
  if (preferences.pauseUnreadable === true) return { kind: "unknown" };
  const until = preferences.pausedUntil;
  return until !== undefined && now < until * 1000
    ? { kind: "until", until }
    : { kind: "none" };
}
/** Whether a pause, known or unknown, holds alerts at `now`. */
export const isPaused = (
  preferences: Parameters<typeof pauseState>[0],
  now = Date.now(),
) => pauseState(preferences, now).kind !== "none";
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences =
  Object.freeze({
    enabled: true,
    notifyWhileViewing: false,
    sound: true,
    sounds: DEFAULT_CATEGORY_SOUNDS,
    categories: Object.freeze({
      mention: true,
      direct: true,
      thread: true,
      agent: true,
    }),
  });
const KEY = "buzz-notification-preferences.v1";
const PAUSE_KEY = "buzz-notification-pause.v1";
const ASKED_KEY = "buzz-notification-permission-asked.v1";
const REMINDED_KEY = "buzz-notification-reminder.v1";
export const REMINDER_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
// Values saved before per-category sounds existed omit `sounds`; they get the
// defaults rather than failing restore and pausing alerts. So does a category
// whose saved name this build does not bundle (one chosen on a newer build).
function parseSounds(raw: unknown): CategorySounds {
  if (raw === undefined) return DEFAULT_CATEGORY_SOUNDS;
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid notification sounds");
  const value = raw as Record<string, unknown>;
  const sounds: Record<NotificationCategory, SoundName> = {
    ...DEFAULT_CATEGORY_SOUNDS,
  };
  for (const category of NOTIFICATION_CATEGORIES) {
    const picked = value[category];
    if (isSoundName(picked)) sounds[category] = picked;
  }
  return Object.freeze(sounds);
}
export function parsePreferences(raw: unknown): NotificationPreferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid notification preferences");
  const value = raw as Record<string, unknown>;
  if (
    typeof value.enabled !== "boolean" ||
    typeof value.notifyWhileViewing !== "boolean" ||
    typeof value.sound !== "boolean" ||
    (value.pausedUntil !== undefined &&
      !(
        Number.isSafeInteger(value.pausedUntil) &&
        (value.pausedUntil as number) > 0
      )) ||
    !value.categories ||
    typeof value.categories !== "object" ||
    Array.isArray(value.categories)
  )
    throw new Error("Invalid notification preferences");
  const categories = Object.entries(value.categories);
  if (
    categories.length > 128 ||
    categories.some(
      ([key, enabled]) =>
        !/^[a-z0-9][a-z0-9._/-]{0,255}$/.test(key) ||
        typeof enabled !== "boolean",
    )
  )
    throw new Error("Invalid notification categories");
  return Object.freeze({
    enabled: value.enabled,
    notifyWhileViewing: value.notifyWhileViewing,
    sound: value.sound as boolean,
    sounds: parseSounds(value.sounds),
    categories: Object.freeze(Object.fromEntries(categories)),
    ...(value.pausedUntil === undefined
      ? {}
      : { pausedUntil: value.pausedUntil as number }),
    ...(value.pauseUnreadable === true ? { pauseUnreadable: true } : {}),
  });
}
// The wake timer's longest step: a sleeping Mac doesn't count down timers, so
// a pause ends on screen within this long of waking even without focus.
const PAUSE_CHECK_MS = 60_000;
export function createNotificationPreferences(
  host: Window | undefined = typeof window === "undefined" ? undefined : window,
) {
  let viewer: string | undefined;
  let disposed = false;
  const listeners = new Set<() => void>();
  let wake: ReturnType<typeof setTimeout> | undefined;
  const key = () => `${KEY}:${viewer ?? "device"}`;
  // The end time has a key of its own, so builds that predate pausing, which
  // rewrite the choices without it, never end a pause early.
  const pauseKey = () => `${PAUSE_KEY}:${viewer ?? "device"}`;
  function storedPause(): number | undefined {
    const raw = host?.localStorage.getItem(pauseKey());
    const until = raw === null || raw === undefined ? Number.NaN : Number(raw);
    return Number.isSafeInteger(until) && until > 0 ? until : undefined;
  }
  // The choices and the pause are two independent cells, one per key. Each
  // holds what it last read, plus any change made here that is not saved
  // yet, layered on top; neither a save nor another window's change to one
  // key touches the other. A cell whose key could not be read is unknown:
  // it shows its fail-safe fallback and never writes, so a default can't
  // replace a choice that storage still holds.
  function cell<T extends object>(
    name: () => string,
    read: () => T,
    write: (value: T) => void,
    fallback: T,
  ) {
    let base = fallback;
    let pending: Partial<T> | undefined;
    const self = {
      name,
      /** The key could not be read, so `value` builds on the fallback. */
      broken: false,
      get value(): T {
        return { ...(self.broken ? fallback : base), ...pending };
      },
      /** A change made here that storage has not taken yet. */
      get unsaved() {
        return pending !== undefined;
      },
      /** Rereads the key; a change still unsaved here stays on top. */
      load() {
        try {
          base = read();
          self.broken = false;
        } catch {
          self.broken = true;
        }
      },
      set(patch: Partial<T>) {
        pending = { ...pending, ...patch };
      },
      /** Writes a change made here, once the key has been read. */
      save() {
        if (!pending || self.broken) return;
        try {
          if (!host) throw new Error("No browser storage");
          const value = self.value;
          write(value);
          base = value;
          pending = undefined;
        } catch {
          /* stays pending; the snapshot asks to retry */
        }
      },
      /** Forgets a change made here that never saved, keeping what was read. */
      drop() {
        pending = undefined;
      },
      reset() {
        self.drop();
        self.load();
      },
    };
    return self;
  }
  type Choices = Omit<
    NotificationPreferences,
    "pausedUntil" | "pauseUnreadable"
  >;
  type Pause = { pausedUntil?: number | undefined };
  const withoutPause = ({
    pausedUntil: _until,
    pauseUnreadable: _unreadable,
    ...choices
  }: NotificationPreferences): Choices => choices;
  const choices = cell<Choices>(
    key,
    () => {
      const raw = host?.localStorage.getItem(key());
      return withoutPause(
        parsePreferences(
          raw ? JSON.parse(raw) : DEFAULT_NOTIFICATION_PREFERENCES,
        ),
      );
    },
    (value) => host?.localStorage.setItem(key(), JSON.stringify(value)),
    // Never turn alerts on because stored off intent could not be read.
    { ...DEFAULT_NOTIFICATION_PREFERENCES, enabled: false },
  );
  // Only an explicit pause or Resume writes the end time. A pause ending
  // writes nothing: every reader asks whether now is before it, so a past
  // end time left in storage holds nothing, and the next pause replaces it.
  const pause = cell<Pause>(
    pauseKey,
    () => ({ pausedUntil: storedPause() }),
    ({ pausedUntil }) =>
      pausedUntil === undefined
        ? host?.localStorage.removeItem(pauseKey())
        : host?.localStorage.setItem(pauseKey(), String(pausedUntil)),
    // Unused: an unreadable pause is unknown (see `pauseNow`), never this.
    {},
  );

  // The pause as the snapshot carries it: a failed read is unknown whatever
  // change is pending here, then a change made here, then the last good
  // read. An end time already past is no pause. Nothing in the store reads
  // the pause cell otherwise.
  //
  // A window never concludes a pause ended from what it last read: another
  // window may have extended it before that change's storage event arrives.
  // So once the end time here has passed, the key is read again (storage is
  // synchronous) and the pause is what is saved now; a key that can't be
  // read is unknown. An end time this window couldn't save is moot once it
  // has passed, so it gives way to the saved pause too; an unsaved Resume
  // stays, as the person's explicit choice.
  function pauseNow(): Pick<
    NotificationPreferences,
    "pausedUntil" | "pauseUnreadable"
  > {
    const passed = (until: number | undefined) =>
      until !== undefined && until * 1000 <= Date.now();
    if (!pause.broken && passed(pause.value.pausedUntil)) {
      if (pause.unsaved) pause.drop();
      pause.load();
    }
    if (pause.broken) return { pauseUnreadable: true };
    const { pausedUntil } = pause.value;
    return pausedUntil === undefined || passed(pausedUntil)
      ? {}
      : { pausedUntil };
  }
  // Whether the snapshot's pause no longer matches the pause as saved now.
  const stale = (now: ReturnType<typeof pauseNow>) =>
    now.pausedUntil !== state.preferences.pausedUntil ||
    now.pauseUnreadable !== state.preferences.pauseUnreadable;
  let state = {
    preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    error: null as string | null,
  };
  const notify = () => {
    for (const listener of listeners) listener();
  };
  // Composes the snapshot from both cells, tells subscribers and rearms the
  // pause check.
  function publish() {
    compose();
    notify();
    checkPause();
  }
  function compose() {
    state = {
      preferences: parsePreferences({ ...choices.value, ...pauseNow() }),
      // An off action takes effect even if persistence fails.
      error:
        choices.broken || pauseNow().pauseUnreadable
          ? "Notification preferences could not be restored. Alerts are paused; retry loading your settings."
          : choices.unsaved || pause.unsaved
            ? "These notification choices are active, but could not be saved on this device. Retry saving."
            : null,
    };
  }
  // Every way in reads through this first, so no reader or writer acts on a
  // pause that has ended or changed since it was last read: the snapshot,
  // and so delivery and the agent read, and every change, including Retry,
  // which therefore can't save an end time that has passed. A read may come
  // during a render, so it composes the snapshot at once and tells
  // subscribers just after.
  let telling = false;
  function refresh() {
    if (disposed || !stale(pauseNow())) return;
    compose();
    if (telling) return;
    telling = true;
    queueMicrotask(() => {
      telling = false;
      if (disposed) return;
      notify();
      checkPause();
    });
  }
  // Arms a wake for the end of a running pause; at the end the snapshot is
  // composed again from the pause as saved then. It never writes.
  function checkPause() {
    if (wake !== undefined) clearTimeout(wake);
    wake = undefined;
    if (disposed) return;
    const now = pauseNow();
    // The pause the snapshot shows ended or was changed: compose it again.
    if (stale(now)) return publish();
    // A pause that could not be read holds alerts; read it again soon.
    if (now.pauseUnreadable) {
      wake = setTimeout(() => {
        pause.load();
        publish();
      }, PAUSE_CHECK_MS);
      return;
    }
    const until = now.pausedUntil;
    if (until === undefined) return;
    wake = setTimeout(
      checkPause,
      Math.min(until * 1000 - Date.now(), PAUSE_CHECK_MS),
    );
  }
  function update(patch: NotificationPreferencesPatch) {
    if (disposed) return false;
    refresh();
    const next = parsePreferences({ ...state.preferences, ...patch });
    // A change records only the choices it names, as read back normalized.
    const named = Object.keys(patch).filter((name) => name !== "pausedUntil");
    if (named.length)
      choices.set(
        Object.fromEntries(
          named.map((name) => [name, next[name as keyof Choices]]),
        ) as Partial<Choices>,
      );
    if ("pausedUntil" in patch) pause.set({ pausedUntil: next.pausedUntil });
    // Then, and so on Retry saving (an empty patch), each key that could not
    // be read is read again, and each key with a change made here is saved.
    for (const each of [choices, pause]) {
      if (each.broken) each.load();
      each.save();
    }
    publish();
    return state.error === null;
  }
  // Selecting an account or reloading reads both keys afresh, dropping
  // changes this window could not save.
  function restore() {
    choices.reset();
    pause.reset();
    publish();
  }
  const changed = (event: StorageEvent) => {
    const cells = [choices, pause].filter(
      (each) => event.key === null || event.key === each.name(),
    );
    if (!cells.length) return;
    try {
      if (event.storageArea !== host?.localStorage) return;
    } catch {
      /* the read reports the failure */
    }
    for (const each of cells) each.load();
    publish();
  };
  // Returning to Buzz checks a pause at once rather than at the next step.
  // Returning also rereads a key that could not be read.
  const visible = () => {
    if (!choices.broken && !pause.broken) return checkPause();
    for (const each of [choices, pause]) if (each.broken) each.load();
    publish();
  };
  restore();
  host?.addEventListener("storage", changed);
  host?.addEventListener("focus", visible);
  host?.document?.addEventListener("visibilitychange", visible);
  return {
    snapshot() {
      refresh();
      return state;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    selectViewer(next: string | undefined) {
      if (disposed || next === viewer) return;
      if (next !== undefined && !/^[a-f0-9]{64}$/.test(next))
        throw new Error("Invalid notification viewer");
      viewer = next;
      restore();
    },
    update,
    /** Holds alerts until `until`, Unix seconds between now and
     * `pauseCeiling()`, leaving every other choice as it is. */
    pause(until: number) {
      if (
        !Number.isSafeInteger(until) ||
        until * 1000 <= Date.now() ||
        until > pauseCeiling()
      )
        throw new Error(
          `A pause ends after now and within ${PAUSE_MAX_DAYS} days`,
        );
      return update({ pausedUntil: until });
    },
    resume: () => update({ pausedUntil: undefined }),
    /** Whether an account is selected, so choices land where it reads them. */
    hasViewer: () => viewer !== undefined,
    live: () => !disposed,
    reload() {
      if (!disposed) restore();
    },
    /** True at most once a week per device: records the missed-alert
     * reminder before it shows. Storage that cannot be read or written never
     * shows it, so it can't repeat on every alert. */
    claimReminder(now = Date.now()) {
      try {
        if (disposed || !host) return false;
        const last = Number(host.localStorage.getItem(REMINDED_KEY));
        if (last > 0 && now - last < REMINDER_INTERVAL_MS) return false;
        host.localStorage.setItem(REMINDED_KEY, String(now));
        return true;
      } catch {
        return false;
      }
    },
    /** True once per device, for every account: records the automatic system
     * permission request before it is sent. Storage that cannot be read or
     * written counts as already asked, so the prompt never repeats. */
    claimAutomaticRequest() {
      try {
        if (disposed || !host || host.localStorage.getItem(ASKED_KEY) !== null)
          return false;
        host.localStorage.setItem(ASKED_KEY, "1");
        return true;
      } catch {
        return false;
      }
    },
    dispose() {
      disposed = true;
      if (wake !== undefined) clearTimeout(wake);
      host?.removeEventListener("storage", changed);
      host?.removeEventListener("focus", visible);
      host?.document?.removeEventListener("visibilitychange", visible);
      listeners.clear();
    },
  };
}
