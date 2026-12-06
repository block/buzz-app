import { isTauri } from "@tauri-apps/api/core";
import type { PluginModule } from "../../plugins/api";
import type { Notices } from "../../features/notices/service";
import { VideoConferenceIcon } from "../../shared/design-system/icons/index";
import { MeetLauncher } from "./MeetLauncher";
import { MeetSettings } from "./MeetSettings";

// Start a Google Meet from a conversation and post its join link. Sign-in and
// meeting creation are native (src-tauri/src/google_meet.rs).
export const inject = ["panels", "relay", "settingsCards"];
export const apply: PluginModule["apply"] = (ctx) => {
  if (!isTauri()) return;
  const notices = () => ctx.reflect.get("notices") as Notices | undefined;
  ctx.panels.register({
    id: "meet",
    title: "Google Meet",
    // Launcher only: the button acts at once and opens no panel.
    matches: () => false,
    channelLauncher: (props) => (
      <MeetLauncher {...props} relay={ctx.relay} notices={notices} />
    ),
    component: () => null,
  });
  ctx.settingsCards.register({
    id: "account",
    title: "Google Meet",
    icon: VideoConferenceIcon,
    personal: true,
    component: MeetSettings,
  });
};
