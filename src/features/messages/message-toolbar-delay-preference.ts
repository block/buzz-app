import type { DeviceSetting } from "../../shared/device-settings";
import { deviceChoicePreference } from "./device-preference";

export function parseMessageToolbarDelay(value: string | null): 0 | 350 | 700 {
  if (value === "350") return 350;
  if (value === "700") return 700;
  return 0;
}

export const messageToolbarDelayPreference = deviceChoicePreference(
  "buzz-message-toolbar-delay.v1",
  "buzz-message-toolbar-delay-changed",
  0,
  parseMessageToolbarDelay,
);

export const messageToolbarDelaySetting = {
  key: "conversations.message_toolbar_delay",
  description:
    "How long the pointer must hover over a message before its toolbar appears, in milliseconds. 0 shows it immediately.",
  schema: { type: "integer", minimum: 0, maximum: 700, multipleOf: 350 },
  ...messageToolbarDelayPreference.setting,
} as const satisfies DeviceSetting;
