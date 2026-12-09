import type { PluginModule } from "../../plugins/api";
import { needsAttention } from "../../features/messages/ScheduleSend";
import type { ScheduledSends } from "../../features/relay/scheduled-sends";
import { ScheduledPage } from "./ScheduledPage";

export const inject = ["pages", "relay", "navigation"];

/** Every scheduled message in the community, listed in the sidebar while
 * there is one to show. */
export const apply: PluginModule["apply"] = (ctx) => {
  const { relay, navigation } = ctx;
  const page = {
    id: "scheduled",
    title: "Scheduled",
    layout: "workspace",
    // Listed by the Messages sidebar's own Scheduled section, not as a plugin.
    conversationNavigation: true,
    component: () => <ScheduledPage relay={relay} navigator={navigation} />,
  } as const;
  ctx.effect(() => {
    let bound: ScheduledSends | undefined;
    let unbind: (() => void) | undefined;
    let remove: (() => void) | undefined;
    const show = () => {
      const visible = !!bound?.snapshot().schedules.some(needsAttention);
      if (visible && !remove) remove = ctx.pages.register(page);
      else if (!visible && remove) {
        remove();
        remove = undefined;
      }
    };
    const bind = () => {
      const connection = relay.snapshot();
      const next =
        connection.status === "ready"
          ? connection.session.scheduledSends
          : undefined;
      if (next !== bound) {
        unbind?.();
        bound = next;
        unbind = next?.subscribe(show);
        void next?.refresh();
      }
      show();
    };
    bind();
    const stop = relay.subscribe(bind);
    return () => {
      stop();
      unbind?.();
      remove?.();
    };
  });
};
