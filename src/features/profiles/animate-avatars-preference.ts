import type { DeviceSetting } from "../../shared/device-settings";
import { devicePreference } from "../messages/device-preference";

/** Whether uploaded avatar animations play when nobody has chosen. */
export const ANIMATE_AVATARS_BY_DEFAULT = true;

/** Device-local choice to play uploaded avatar animations. Off keeps every
 * avatar still and downloads no animation; Reduce Motion keeps them still
 * either way. */
export const animateAvatarsPreference = devicePreference(
  "buzz-animate-avatars.v1",
  "buzz-animate-avatars-changed",
  ANIMATE_AVATARS_BY_DEFAULT,
);

/** Playing uploaded avatar animations, as a device setting. */
export const animateAvatarsSetting = {
  key: "appearance.animate_avatars",
  description:
    "Plays an agent's uploaded animated picture once, then returns to its still. Off keeps every avatar still; on, Reduce motion still keeps them still.",
  schema: { type: "boolean" },
  applies: "Uploaded animated pictures only; Reduce motion keeps them still.",
  read: () => ({
    value: animateAvatarsPreference.read(),
    unsaved: animateAvatarsPreference.unsaved(),
  }),
  write: (value) => {
    animateAvatarsPreference.set(value as boolean);
  },
  subscribe: animateAvatarsPreference.subscribe,
} as const satisfies DeviceSetting;
