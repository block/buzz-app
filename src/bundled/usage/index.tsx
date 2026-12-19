import { msg } from "@lingui/core/macro";
import { useSyncExternalStore } from "react";
import type { PluginModule } from "../../plugins/api";
import type { Agents } from "../../features/agents/service";
import type { Navigation } from "../../features/navigation/controller";
import type { RelayData } from "../../features/relay/service";
import type { SettingsCard } from "../../features/settings/service";
import { i18n } from "../../features/localization/service";
import { ChartBarIcon } from "../../shared/design-system/icons";
import { TodaySpend } from "./TodaySpend";
import { todayStore } from "./today";
import { UsagePage } from "./UsagePage";

export const inject = [
  "settingsCards",
  "agents",
  "navigation",
  "relay",
  "conversation",
];
export const apply: PluginModule["apply"] = (ctx) => {
  const { agents, navigation, relay } = ctx;
  // The title resolves at registration, so Settings search would otherwise
  // match the startup language's name forever. Re-register on a language
  // change.
  const card: Omit<SettingsCard, "title"> = {
    id: "usage",
    icon: ChartBarIcon,
    group: "Plugins",
    component: () => (
      <UsageCard agents={agents} relay={relay} open={navigation.open} />
    ),
  };
  let remove: (() => void) | undefined;
  const show = () => {
    remove?.();
    remove = ctx.settingsCards.register({
      ...card,
      title: i18n._(msg`Usage`),
    });
  };
  show();
  const off = i18n.on("change", show);
  ctx.effect(() => () => {
    off();
    remove?.();
  });
  const today = todayStore(agents);
  ctx.effect(() => () => today.dispose());
  const openUsage = () =>
    void navigation.open({
      version: 1,
      kind: "settings",
      section: `${ctx.pluginOwner?.id ?? "buzz.usage"}/usage`,
    });
  // Every composer shows it beside Send, a thread's too: an inline thread
  // covers its channel's. All read one store, so two in view always agree.
  ctx.conversation.registerTool({
    id: "today",
    title: "Today’s agent spend",
    placement: "send",
    component: () => <TodaySpend store={today} openUsage={openUsage} />,
  });
};

/** Each community's filters are its own: a switch shows that community's. */
function UsageCard({
  agents,
  relay,
  open,
}: {
  agents: Agents;
  relay: RelayData;
  open: Navigation["open"];
}) {
  const scope = useSyncExternalStore(
    relay.subscribe,
    () => relay.snapshot().scope,
    () => relay.snapshot().scope,
  );
  return (
    <UsagePage key={scope} viewScope={scope} agents={agents} open={open} />
  );
}
