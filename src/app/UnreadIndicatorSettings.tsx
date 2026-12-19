import { SettingsGroup } from "../shared/design-system/ui/SettingsGroup";
import { InlineHeader } from "../shared/design-system/ui/Header";
import { ToastNotice } from "../shared/design-system/ui/Toast";
import { useLingui } from "@lingui/react/macro";
import { useSyncExternalStore } from "react";
import type { UnreadIndicator } from "../features/notifications/indicator";
import { Button } from "../shared/design-system/ui/Button";
import { SwitchPreferenceRow } from "../shared/design-system/ui/SwitchPreferenceRow";
import { usePermissionCheck } from "./usePermissionCheck";

export function UnreadIndicatorSettings({
  indicator,
  active = true,
}: {
  indicator: UnreadIndicator;
  active?: boolean;
}) {
  const { t, i18n } = useLingui();
  const state = useSyncExternalStore(indicator.subscribe, indicator.snapshot);
  const [checking, checkPermission] = usePermissionCheck(indicator.refresh);
  if (!indicator.available) return null;
  return (
    <div className="space-y-3" lang={i18n.locale}>
      <InlineHeader title={t`Dock unread badge`} />
      <SettingsGroup>
        <SwitchPreferenceRow
          label={t`Show a dot for other unread messages`}
          description={t`The badge counts Activity. This adds a dot for everything else.`}
          checked={state.unreadDot}
          onCheckedChange={indicator.setUnreadDot}
        />
      </SettingsGroup>
      <SettingsGroup layout="form">
        {state.permission === "unavailable" && (
          <p className="text-body-sm text-subtle">
            {t`Dock badges require a bundled macOS app and aren’t available from the development server.`}
          </p>
        )}
        {state.permission !== "unavailable" && (
          <p role="status" className="text-body-sm text-muted">
            {state.requesting
              ? t`Waiting for system permission…`
              : {
                  default: t`Allow notifications and badges to show the unread dot.`,
                  setup: t`Set up Dock badges to show the unread dot.`,
                  enabled: t`Buzz can show Dock badges.`,
                  disabled: t`Dock badges for Buzz are off in System Settings.`,
                  denied: t`Notifications for Buzz are off in System Settings.`,
                }[state.permission]}
          </p>
        )}
        {state.permission !== "unavailable" && (
          <div className="flex flex-wrap gap-2">
            {(state.permission === "default" ||
              state.permission === "setup") && (
              <Button
                type="button"
                disabled={state.requesting}
                onClick={() => void indicator.request()}
              >
                {state.permission === "setup"
                  ? t`Set up Dock badges`
                  : t`Allow notifications and badges`}
              </Button>
            )}
            {(state.permission === "disabled" ||
              state.permission === "denied") && (
              <Button type="button" onClick={indicator.openSettings}>
                {t`Open System Settings`}
              </Button>
            )}
            <Button
              type="button"
              disabled={state.requesting}
              loading={checking}
              onClick={checkPermission}
            >
              {t`Check Dock permission`}
            </Button>
          </div>
        )}
      </SettingsGroup>
      {active && state.error && (
        <ToastNotice
          title={t`Dock badge unavailable`}
          description={state.error}
          descriptionLang="en"
          lang={i18n.locale}
        />
      )}
    </div>
  );
}
