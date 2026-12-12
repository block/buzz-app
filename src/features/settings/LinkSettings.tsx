import { useState } from "react";
import { InlineHeader } from "../../shared/design-system/ui/Header";
import { SettingsGroup } from "../../shared/design-system/ui/SettingsGroup";
import { SwitchPreferenceRow } from "../../shared/design-system/ui/SwitchPreferenceRow";
import type { LinkPreference } from "./link-preference";

export function LinkSettings({
  active,
  preference,
  label,
  description,
  regionLabel,
  className,
}: {
  active(): boolean;
  preference: LinkPreference;
  label: string;
  description: string;
  regionLabel: string;
  className?: string;
}) {
  const enabled = preference.usePreference();
  const [error, setError] = useState(false);
  return (
    <section aria-label={regionLabel} className={className}>
      <InlineHeader title="Links" />
      <SettingsGroup>
        <SwitchPreferenceRow
          label={label}
          description={description}
          checked={enabled}
          onCheckedChange={(next) => {
            if (!active()) return;
            try {
              preference.set(next);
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
