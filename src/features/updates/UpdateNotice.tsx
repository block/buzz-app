import { useSyncExternalStore } from "react";
import { useLingui } from "@lingui/react/macro";
import { Button } from "../../shared/design-system/ui/Button";
import { ToastNotice } from "../../shared/design-system/ui/Toast";
import { blockedUpdateMessage, type Updates } from "./updates";

/** Reports a failed install and its retry outside Settings; the top-bar action offers ready updates. */
export function UpdateNotice({ updates }: { updates: Updates }) {
  const { t, i18n } = useLingui();
  const status = useSyncExternalStore(
    updates.subscribe,
    updates.snapshot,
    updates.snapshot,
  );
  const inline = useSyncExternalStore(
    updates.subscribe,
    updates.inlineVisible,
    updates.inlineVisible,
  );
  const recovery = useSyncExternalStore(
    updates.subscribe,
    updates.noticeRecovery,
    updates.noticeRecovery,
  );
  const channel = useSyncExternalStore(
    updates.subscribe,
    updates.channelSnapshot,
    updates.channelSnapshot,
  );
  if (!recovery || inline) return null;
  const { state } = status;
  const descriptions = {
    idle: "",
    ready: "",
    installing: "",
    checking: t`Checking for updates...`,
    available: t`Preparing update...`,
    downloading: t`Downloading update...`,
    "up-to-date": channel.selected
      ? t`You're on the current version for your update channel.`
      : t`You're on the latest version.`,
    blocked: state === "blocked" ? blockedUpdateMessage(status.version) : "",
    unavailable: t`Automatic updates aren't available on this build. Download the latest release manually.`,
    error: "",
  };
  return (
    <ToastNotice
      title={state === "error" ? t`Update failed` : t`Software Updates`}
      description={
        status.state === "error" ? status.message : descriptions[state]
      }
      {...(state === "error" ? { descriptionLang: "en" } : {})}
      lang={i18n.locale}
      tone={state === "error" ? "error" : "info"}
      onDismiss={updates.dismissNotice}
      closeLabel={t`Dismiss update notification`}
    >
      <Button
        type="button"
        size="sm"
        loading={["checking", "available", "downloading"].includes(state)}
        onClick={() => void updates.checkForUpdate()}
      >
        {t`Retry`}
      </Button>
    </ToastNotice>
  );
}
