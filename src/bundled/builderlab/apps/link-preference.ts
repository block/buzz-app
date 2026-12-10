import { createLinkPreference } from "../../../features/settings/link-preference";

export const builderlabLinkPreference = createLinkPreference(
  "buzz.builderlab.open-app-links-in-buzz.v1",
  "buzz-builderlab-app-link-preference-changed",
);

export const openBuilderlabAppsInBuzz = builderlabLinkPreference.read;
export const setOpenBuilderlabAppsInBuzz = builderlabLinkPreference.set;
export const useOpenBuilderlabAppsInBuzz =
  builderlabLinkPreference.usePreference;
