import { createLinkPreference } from "../../features/settings/link-preference";

export const githubLinkPreference = createLinkPreference(
  "buzz.github.open-links-in-buzz.v1",
  "buzz-github-link-preference-changed",
);

export const openGitHubLinksInBuzz = githubLinkPreference.read;
export const setOpenGitHubLinksInBuzz = githubLinkPreference.set;
export const useOpenGitHubLinksInBuzz = githubLinkPreference.usePreference;
