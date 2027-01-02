import type { DeviceSetting } from "../../shared/device-settings";
import { devicePreference } from "../messages/device-preference";

export const newWorkspaceSortPreference = devicePreference(
  "buzz-new-workspaces-recent.v1",
  "buzz-new-workspaces-recent-changed",
);

export const newWorkspaceSortSetting = {
  key: "sidebar.new_workspaces_recent",
  description: "Start new workspaces in Recent order.",
  schema: { type: "boolean" },
  applies: "New workspaces created on this device.",
  read: () => ({
    value: newWorkspaceSortPreference.read(),
    unsaved: newWorkspaceSortPreference.unsaved(),
  }),
  write: (value) => newWorkspaceSortPreference.set(value as boolean),
  subscribe: newWorkspaceSortPreference.subscribe,
} as const satisfies DeviceSetting;
