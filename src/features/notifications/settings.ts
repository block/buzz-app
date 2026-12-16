import {
  formatInstant,
  formatLocalInstant,
  parseInstant,
  type DeviceSetting,
  type SettingValue,
} from "../../shared/device-settings";
import {
  OWN_AGENT_MESSAGES,
  PAUSE_MAX_DAYS,
  pauseState,
  type createNotificationPreferences,
  type NotificationPreferences,
  type NotificationPreferencesPatch,
} from "./preferences";
import { SOUND_NAMES } from "./sound";

type Store = ReturnType<typeof createNotificationPreferences>;

/** The signed-in account's notification choices, as agents and plugins see
 * them: everything Settings › Notifications offers except the system
 * permission, which only the person can grant. */
export function notificationSettings(store: Store) {
  const preferences = () => store.snapshot().preferences;
  const setting = <K extends string>(
    key: K,
    /** A function for text that changes, read each time it is listed. */
    description: string | (() => string),
    schema: DeviceSetting["schema"],
    value: (preferences: NotificationPreferences) => SettingValue,
    patch: (value: SettingValue) => NotificationPreferencesPatch | "resume",
  ) =>
    ({
      key,
      get description() {
        return typeof description === "string" ? description : description();
      },
      schema,
      read: () => ({
        value: value(preferences()),
        unsaved: store.snapshot().error,
      }),
      write(next) {
        // Before sign-in choices would land under a key no account reads.
        if (!store.hasViewer())
          throw new Error(
            "No account is signed in, so there are no notification settings to change.",
          );
        const change = patch(next);
        if (change === "resume") store.resume();
        else if (change.pausedUntil !== undefined)
          store.pause(change.pausedUntil);
        else store.update(change);
      },
      live: store.live,
      subscribe: store.subscribe,
    }) satisfies DeviceSetting<K>;
  const category = <K extends string>(
    key: K,
    id: string,
    description: string,
  ) =>
    setting(
      `notifications.categories.${key}` as const,
      `${description} Off holds just these alerts; the rest follow their own switches.`,
      { type: "boolean" },
      ({ categories }) => categories[id] !== false,
      (next) => ({
        categories: { ...preferences().categories, [id]: next as boolean },
      }),
    );
  const sound = <K extends "mention" | "direct" | "thread" | "agent">(
    key: K,
    label: string,
  ) =>
    setting(
      `notifications.sounds.${key}` as const,
      `The sound ${label} alerts play, or silent. Plays only while notifications.sound is on.`,
      { type: "string", enum: [...SOUND_NAMES, "silent"] },
      ({ sounds }) => sounds[key],
      (next) =>
        ({
          sounds: { ...preferences().sounds, [key]: next as string },
        }) as NotificationPreferencesPatch,
    );
  return [
    setting(
      "notifications.enabled",
      "Desktop alerts for this account. Off silences every alert until turned back on, and keeps every other choice as it is. Alerts also need the system's permission, which only the person can grant in Settings.",
      { type: "boolean" },
      ({ enabled }) => enabled,
      (next) => ({ enabled: next as boolean }),
    ),
    setting(
      "notifications.paused_until",
      () =>
        `Holds all alerts on this computer only, until this time; the person's phone and other computers keep alerting. Alerts resume on their own at the end, even across a restart or sleep. "" resumes now. A pause leaves notifications.enabled and every other choice as they are; while enabled is off, alerts stay off after the pause ends. Give times with an offset; the person's clock reads ${formatLocalInstant(Date.now())} now, so say end times back to them in that zone.`,
      { type: "string", format: "date-time", maximumDays: PAUSE_MAX_DAYS },
      (value) => {
        const pause = pauseState(value);
        return pause.kind === "until" ? formatInstant(pause.until) : "";
      },
      (next) =>
        next === "" ? "resume" : { pausedUntil: parseInstant(next) as number },
    ),
    setting(
      "notifications.sound",
      "Whether alerts play a sound. Each kind's sound is notifications.sounds.*.",
      { type: "boolean" },
      ({ sound }) => sound,
      (next) => ({ sound: next as boolean }),
    ),
    setting(
      "notifications.notify_while_viewing",
      "Whether a message alerts even while its conversation is on screen in a focused Buzz window.",
      { type: "boolean" },
      ({ notifyWhileViewing }) => notifyWhileViewing,
      (next) => ({ notifyWhileViewing: next as boolean }),
    ),
    category("mention", "mention", "Alerts for mentions."),
    category("direct", "direct", "Alerts for direct messages."),
    category("thread", "thread", "Alerts for replies in threads."),
    category("agent", "agent", "Alerts when a Solo chat finishes."),
    category(
      "own_agent_messages",
      OWN_AGENT_MESSAGES,
      "Alerts for mentions, direct messages and thread replies sent by this person's own agents.",
    ),
    sound("mention", "mention"),
    sound("direct", "direct message"),
    sound("thread", "thread reply"),
    sound("agent", "Solo chat completion"),
  ];
}
