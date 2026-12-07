import { useState } from "react";
import { InlineHeader } from "../../../shared/design-system/ui/Header";
import { SettingsGroup } from "../../../shared/design-system/ui/SettingsGroup";
import { SwitchPreferenceRow } from "../../../shared/design-system/ui/SwitchPreferenceRow";
import {
  setOpenBuilderlabAppsInBuzz,
  useOpenBuilderlabAppsInBuzz,
} from "./link-preference";

export function LinkSettings({ active }: { active(): boolean }) {
  const enabled = useOpenBuilderlabAppsInBuzz();
  const [error, setError] = useState(false);
  return (
    <section
      aria-label="Builderlab app link settings"
      className="mb-section-gap"
    >
      <InlineHeader title="Links" />
      <SettingsGroup>
        <SwitchPreferenceRow
          label="Open Builderlab apps in Buzz"
          description="Open Builderlab app links in Buzz. Turn off to use your system browser. This applies to all communities on this device."
          checked={enabled}
          onCheckedChange={(next) => {
            if (!active()) return;
            try {
              setOpenBuilderlabAppsInBuzz(next);
              setError(false);
            } catch {
              setError(true);
            }
          }}
        />
      </SettingsGroup>
      {error && (
        <p role="alert" className="text-body-sm text-danger">
          Your choice could not be saved. Try changing it again.
        </p>
      )}
    </section>
  );
}
