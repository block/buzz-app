// Settings → Agent setup → Agent behavior: whether agents the app stopped by
// closing or reloading carry on at the next start without asking.
import { useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { SwitchPreferenceRow } from "../../shared/design-system/ui/SwitchPreferenceRow";
import { ToastNotice } from "../../shared/design-system/ui/Toast";
import { i18n } from "../localization/service";
import { autoResumes, setAutoResumes } from "./auto-resume";
import type { AgentStore } from "./store";

export function AutoResumePreference({
  store,
  active,
}: {
  store: AgentStore;
  active: boolean;
}) {
  const { t } = useLingui();
  const [checked, setChecked] = useState(() => autoResumes(store));
  const [failed, setFailed] = useState<boolean | null>(null);
  /** Counts changes, so only the latest one's failure is shown. */
  const latest = useRef(0);
  const change = (on: boolean) => {
    const request = ++latest.current;
    setChecked(on);
    setFailed(null);
    setAutoResumes(store, on).catch(() => {
      if (request !== latest.current) return;
      // The store holds the saved value again.
      setChecked(autoResumes(store));
      setFailed(on);
    });
  };
  return (
    <>
      <SwitchPreferenceRow
        label={t`Resume interrupted agents automatically`}
        description={t`Agents carry on with requests they were working on when Buzz closed or reloaded, or their harness signed out, without asking. Some still ask first, such as old requests.`}
        checked={checked}
        onCheckedChange={change}
      />
      {active && failed !== null && (
        <ToastNotice
          title={t`Agent preference wasn’t saved`}
          description={t`Your choice to resume interrupted agents couldn’t be saved on this device.`}
          lang={i18n.locale}
        >
          <Button type="button" size="sm" onClick={() => change(failed)}>
            {t`Try again`}
          </Button>
        </ToastNotice>
      )}
    </>
  );
}
