import { expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { ActivityTabsService } from "./activity-tabs";

function host() {
  const root = new Context();
  root.provide("pluginStatus", {
    isActive: () => true,
    subscribe: () => () => {},
  });
  const tabs = new ActivityTabsService(root);
  const plugin = (id: string, apply: (ctx: Context) => void) =>
    root.extend({ pluginOwner: { id, revision: "one" } }).plugin(apply);
  return { root, tabs, plugin };
}

it("refuses an invalid tab or a repeated id", async () => {
  const { root, tabs, plugin } = host();
  const fiber = plugin("example.tickets", (ctx) => {
    const tab = { id: "queue", title: "Tickets", component: () => null };
    for (const invalid of [
      { ...tab, id: "Bad Id" },
      { ...tab, title: " " },
      { ...tab, component: "p" },
      { ...tab, icon: "icon" },
      { ...tab, badge: 3 },
      { ...tab, rows: [] },
      { ...tab, openRow: "open" },
    ])
      expect(() => ctx.activityTabs?.register(invalid as never)).toThrow();
    ctx.activityTabs?.register(tab);
    expect(() => ctx.activityTabs?.register(tab)).toThrow();
  });
  await fiber.await();
  expect(tabs.snapshot().map((tab) => tab.key)).toEqual([
    "example.tickets/queue",
  ]);
  // A tab ends with its plugin.
  await fiber.dispose();
  expect(tabs.snapshot()).toEqual([]);
  await root.fiber.dispose();
});
