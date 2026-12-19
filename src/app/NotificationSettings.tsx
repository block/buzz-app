import { SettingsGroup } from "../shared/design-system/ui/SettingsGroup";
import { Header, InlineHeader } from "../shared/design-system/ui/Header";
import { ToastNotice } from "../shared/design-system/ui/Toast";
import { SwitchPreferenceRow } from "../shared/design-system/ui/SwitchPreferenceRow";
import { Button } from "../shared/design-system/ui/Button";
import { PreferenceRow } from "../shared/design-system/ui/PreferenceRow";
import { Select } from "../shared/design-system/ui/Select";
import { UnreadIndicatorSettings } from "./UnreadIndicatorSettings";
import { usePermissionCheck } from "./usePermissionCheck";
import { useLingui } from "@lingui/react/macro";
import { msg } from "@lingui/core/macro";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import type { NotificationsService } from "../features/notifications/service";
import type { NotificationCategory } from "../features/notifications/preferences";
import {
  RECOMMENDED_SOUND_BY_CATEGORY,
  SOUND_NAMES,
  type SoundName,
  type NotificationSoundPlayback,
  createNotificationSoundPlayback,
} from "../features/notifications/sound";
import styles from "./NotificationSettings.module.css";

// Reference row order: direct messages, mentions, thread replies.
const SOUND_ROWS: readonly NotificationCategory[] = [
  "direct",
  "mention",
  "thread",
  "agent",
];

// Display-text owners for the technical notification categories; the service
// and sound label values stay English. The sound spelling keeps "@" for mentions.
const CATEGORY_MESSAGES = {
  direct: msg`Direct messages`,
  mention: msg`Mentions`,
  thread: msg`Thread replies`,
  agent: msg`Solo chat completions`,
};
const SOUND_MESSAGES = {
  ...CATEGORY_MESSAGES,
  mention: msg`@Mentions`,
};

/** True only for the built-in categories this screen owns display text for. */
function isBuiltinCategory(key: string): key is keyof typeof CATEGORY_MESSAGES {
  return Object.hasOwn(CATEGORY_MESSAGES, key);
}

function AlertSoundRow({
  category,
  value,
  disabled,
  onChange,
}: {
  category: NotificationCategory;
  value: SoundName;
  disabled: boolean;
  onChange: (next: SoundName) => void;
}) {
  const { t } = useLingui();
  const recommended = RECOMMENDED_SOUND_BY_CATEGORY[category];

  const names = [
    "silent",
    recommended,
    ...SOUND_NAMES.filter((name) => name !== recommended).sort(),
  ];
  return (
    <PreferenceRow
      title={t(SOUND_MESSAGES[category])}
      disabled={disabled}
      trailing={
        <Select
          label={t(SOUND_MESSAGES[category])}
          variant="compact"
          disabled={disabled}
          value={value}
          valueLabel={value === "silent" ? t`Silent` : value}
          groups={[
            {
              label: "",
              options: names.map((name) => ({
                value: name,
                label:
                  name === "silent"
                    ? t`Silent`
                    : name === recommended
                      ? t`${name} rec.`
                      : name,
              })),
            },
          ]}
          onValueChange={(next) => onChange(next as SoundName)}
        />
      }
    />
  );
}

export function NotificationSettings({
  notifications,
  active = true,
}: {
  notifications: NotificationsService;
  active?: boolean;
}) {
  const { t, i18n } = useLingui();
  const state = useSyncExternalStore(
    notifications.subscribe,
    notifications.snapshot,
  );
  const { preferences, permission } = state;
  // Only a read: the one automatic system prompt belongs to entering the app
  // and to a window focus, never to this button.
  const [checking, checkPermission] = usePermissionCheck(() =>
    notifications.refreshPermission({ ask: false }),
  );
  const preview = useRef<{
    category: NotificationCategory;
    name: SoundName;
  } | null>(null);
  const previewAudio = useRef<NotificationSoundPlayback | null>(null);
  const stopPreview = useCallback((owner?: NotificationSoundPlayback) => {
    const audio = previewAudio.current;
    if (owner && audio !== owner) return;
    previewAudio.current = null;
    audio?.stop();
    preview.current = null;
  }, []);
  const previewSound = useCallback(
    (category: NotificationCategory, name: SoundName) => {
      stopPreview();
      const audio = createNotificationSoundPlayback(name);
      if (!audio) return;
      previewAudio.current = audio;
      preview.current = { category, name };
      void audio.finished.then(() => stopPreview(audio));
    },
    [stopPreview],
  );
  useEffect(() => () => stopPreview(), [stopPreview]);
  useEffect(() => {
    if (
      preview.current &&
      (!active ||
        !preferences.enabled ||
        !preferences.sound ||
        preferences.categories[preview.current.category] === false ||
        preferences.sounds[preview.current.category] !== preview.current.name)
    )
      stopPreview();
  }, [active, preferences, stopPreview]);
  const desktopAlertsEnabled = !state.developmentPaused && preferences.enabled;
  const permissionStatus = state.developmentPaused
    ? t`Notifications are paused by your local development setting. Remove BUZZ_DEV_NOTIFICATIONS=0 from .env.local and restart the dev server to resume normal behavior. Your saved alert choices are unchanged.`
    : state.requesting
      ? t`Waiting for system permission…`
      : permission === "denied"
        ? state.opensSettings
          ? t`Notifications for Buzz are off in System Settings.`
          : t`Notifications are off. Turn them on in your browser or system settings.`
        : permission === "unsupported"
          ? t`This build can’t show system notifications.`
          : permission === "default"
            ? t`Allow notifications to receive alerts.`
            : null;
  const showPermission =
    (desktopAlertsEnabled || state.developmentPaused) && !!permissionStatus;
  // Granting removes the box and the button that had focus with it.
  const desktopAlertsSwitch = useRef<HTMLElement>(null);
  const shownPermission = useRef(showPermission);
  useLayoutEffect(() => {
    const hidden = shownPermission.current && !showPermission;
    shownPermission.current = showPermission;
    if (
      hidden &&
      (!document.activeElement || document.activeElement === document.body)
    )
      desktopAlertsSwitch.current?.focus();
  }, [showPermission]);
  return (
    <section
      className={styles.root}
      aria-labelledby="notification-settings-title"
      lang={i18n.locale}
    >
      <Header id="notification-settings-title" title={t`Notifications`} />
      <div className="grid grid-cols-1 gap-section-gap">
        <section aria-labelledby="notification-categories-title">
          <InlineHeader
            id="notification-categories-title"
            title={t`Notify me about`}
          />
          <SettingsGroup>
            {state.categories.map(({ key, label }) => {
              const builtin = isBuiltinCategory(key);
              const displayLabel = builtin ? t(CATEGORY_MESSAGES[key]) : label;
              // Original plugin labels are third-party English: mark the
              // fallback row with its own source language instead of the
              // translated section language.
              return builtin ? (
                <SwitchPreferenceRow
                  key={key}
                  label={displayLabel}
                  checked={preferences.categories[key] !== false}
                  onCheckedChange={(enabled) =>
                    notifications.updatePreferences({
                      categories: { ...preferences.categories, [key]: enabled },
                    })
                  }
                />
              ) : (
                <div key={key} lang="en">
                  <SwitchPreferenceRow
                    label={displayLabel}
                    checked={preferences.categories[key] !== false}
                    onCheckedChange={(enabled) =>
                      notifications.updatePreferences({
                        categories: {
                          ...preferences.categories,
                          [key]: enabled,
                        },
                      })
                    }
                  />
                </div>
              );
            })}
          </SettingsGroup>
        </section>
        <section id="setting-delivery" aria-label={t`Desktop delivery`}>
          <InlineHeader title={t`Delivery`} />
          <SettingsGroup>
            <SwitchPreferenceRow
              ref={desktopAlertsSwitch}
              label={t`Desktop alerts`}
              checked={desktopAlertsEnabled}
              disabled={state.developmentPaused}
              onCheckedChange={(enabled) =>
                notifications.updatePreferences({ enabled })
              }
            />
            {showPermission && (
              <div className={styles.permission}>
                <p role="status" className="text-body-sm">
                  {permissionStatus}
                </p>
                {!state.developmentPaused &&
                  (permission === "default" || permission === "denied") && (
                    <div className={styles.actions}>
                      {permission === "default" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="link"
                          disabled={state.requesting}
                          onClick={() => void notifications.requestPermission()}
                        >
                          {t`Allow notifications`}
                        </Button>
                      )}
                      {state.opensSettings ? (
                        permission === "denied" && (
                          <Button
                            type="button"
                            size="sm"
                            variant="link"
                            onClick={() => notifications.openSettings()}
                          >
                            {t`Open System Settings`}
                          </Button>
                        )
                      ) : (
                        // A browser can change site permission without the
                        // window losing focus, so the focus re-read can miss it.
                        <Button
                          type="button"
                          size="sm"
                          variant="link"
                          disabled={state.requesting}
                          loading={checking}
                          onClick={checkPermission}
                        >
                          {t`Check permission`}
                        </Button>
                      )}
                    </div>
                  )}
              </div>
            )}
            {desktopAlertsEnabled && (
              <div className={styles.nestedPreferences}>
                <SwitchPreferenceRow
                  id="setting-viewing"
                  label={t`Notify while viewing`}
                  description={t`Include direct messages in the conversation you’re viewing.`}
                  checked={preferences.notifyWhileViewing}
                  onCheckedChange={(notifyWhileViewing) =>
                    notifications.updatePreferences({ notifyWhileViewing })
                  }
                />
                <SwitchPreferenceRow
                  id="setting-sound"
                  label={t`Sound`}
                  description={t`Choose a sound to preview it.`}
                  checked={preferences.sound}
                  onCheckedChange={(sound) =>
                    notifications.updatePreferences({ sound })
                  }
                />
                {preferences.sound && (
                  <div className={styles.soundRows}>
                    {SOUND_ROWS.map((category) => (
                      <AlertSoundRow
                        key={category}
                        category={category}
                        disabled={preferences.categories[category] === false}
                        value={preferences.sounds[category]}
                        onChange={(next) => {
                          if (next === preferences.sounds[category]) return;
                          notifications.updatePreferences({
                            sounds: {
                              ...preferences.sounds,
                              [category]: next,
                            },
                          });
                          previewSound(category, next);
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </SettingsGroup>
        </section>
        <UnreadIndicatorSettings
          indicator={notifications.indicator}
          active={active}
        />
        {active && state.preferencesError && (
          <ToastNotice
            title={t`Notification choices weren’t saved`}
            description={state.preferencesError}
            descriptionLang="en"
            lang={i18n.locale}
          >
            <Button
              type="button"
              size="sm"
              onClick={() => notifications.updatePreferences({})}
            >
              {t`Retry saving choices`}
            </Button>{" "}
            <Button
              type="button"
              size="sm"
              onClick={() => notifications.reloadPreferences()}
            >
              {t`Reload saved choices`}
            </Button>
          </ToastNotice>
        )}
        {active && state.error && (
          <ToastNotice
            title={t`Buzz couldn’t send the notification`}
            description={state.error}
            descriptionLang="en"
            lang={i18n.locale}
          />
        )}
      </div>
    </section>
  );
}
