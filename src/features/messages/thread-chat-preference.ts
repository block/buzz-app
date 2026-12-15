import type { DeviceSetting } from "../../shared/device-settings";
import { devicePreference } from "./device-preference";

/** Experimental, device-local: threads open in the main pane and read as a
 * flat chat, and a channel can start one from a blank draft. Off by default. */
export const threadChatPreference = devicePreference(
  "buzz-thread-chat.v1",
  "buzz-thread-chat-changed",
  false,
);

/** Threads as chats, as a device setting. */
export const threadChatSetting = {
  key: "conversations.threads_as_chats",
  description:
    "Experimental. Opens every new thread in the main pane as a flat chat, like a Solo chat: every reply in order and the chat composer. Channels get a New thread button that starts one from a blank draft.",
  schema: { type: "boolean" },
  applies:
    "Overrides where new threads open; threads already open in the side pane stay there, and Solo chats are unchanged.",
  read: () => ({
    value: threadChatPreference.read(),
    unsaved: threadChatPreference.unsaved(),
  }),
  write: (value) => {
    threadChatPreference.set(value as boolean);
  },
  subscribe: threadChatPreference.subscribe,
} as const satisfies DeviceSetting;
