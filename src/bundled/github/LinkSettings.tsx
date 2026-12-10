import { LinkSettings as LinkPreferenceSettings } from "../../features/settings/LinkSettings";
import { githubLinkPreference } from "./link-preference";

export function LinkSettings({ active }: { active(): boolean }) {
  return (
    <LinkPreferenceSettings
      active={active}
      preference={githubLinkPreference}
      label="Open GitHub links in Buzz"
      description="Open supported GitHub links in a side panel. Turn off to use your browser. This applies to all communities on this device."
      regionLabel="GitHub link settings"
    />
  );
}
