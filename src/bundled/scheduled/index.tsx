import type { PluginModule } from "../../plugins/api";
import { ScheduledBadge, ScheduledPage } from "./ScheduledPage";

export const inject = ["pages", "relay", "navigation"];

/** Every scheduled message in the community, listed in the sidebar. */
export const apply: PluginModule["apply"] = (ctx) => {
  const { relay, navigation } = ctx;
  ctx.pages.register({
    id: "scheduled",
    title: "Scheduled",
    layout: "workspace",
    primary: true,
    badge: () => <ScheduledBadge relay={relay} />,
    component: () => <ScheduledPage relay={relay} navigator={navigation} />,
  });
};
