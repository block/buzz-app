import type { DeviceSetting } from "../../shared/device-settings";
import { devicePreference } from "../../features/messages/device-preference";

/** Whether hovering the left edge reveals a hidden sidebar when nobody has chosen. */
export const REVEAL_SIDEBAR_ON_HOVER_BY_DEFAULT = false;

/** Device-local choice to temporarily reveal the hidden sidebar when moving the
 * pointer to the left edge of a wide window. */
export const sidebarHoverRevealPreference = devicePreference(
  "buzz-sidebar-hover-reveal.v1",
  "buzz-sidebar-hover-reveal-changed",
  REVEAL_SIDEBAR_ON_HOVER_BY_DEFAULT,
);

/** Revealing the hidden sidebar on left-edge hover, as a device setting. */
export const sidebarHoverRevealSetting = {
  key: "appearance.reveal_sidebar_on_hover",
  description:
    "Temporarily reveals the hidden sidebar when you move the pointer to the left edge of a wide window.",
  schema: { type: "boolean" },
  applies: "Only when the sidebar is hidden on wide windows.",
  read: () => ({
    value: sidebarHoverRevealPreference.read(),
    unsaved: sidebarHoverRevealPreference.unsaved(),
  }),
  write: (value) => {
    sidebarHoverRevealPreference.set(value as boolean);
  },
  subscribe: sidebarHoverRevealPreference.subscribe,
} as const satisfies DeviceSetting;
