import { LinkSettings as LinkPreferenceSettings } from "../../../features/settings/LinkSettings";
import { builderlabLinkPreference } from "./link-preference";

export function LinkSettings({ active }: { active(): boolean }) {
  return (
    <LinkPreferenceSettings
      active={active}
      preference={builderlabLinkPreference}
      label="Open Builderlab apps in Buzz"
      description="Open Builderlab app links in Buzz. Turn off to use your system browser. This applies to all communities on this device."
      regionLabel="Builderlab app link settings"
      className="mb-section-gap"
    />
  );
}
