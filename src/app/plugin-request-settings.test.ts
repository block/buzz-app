import { afterEach, expect, it } from "vitest";
import { createNavigationController } from "../features/navigation/controller";
import {
  createMemoryHistory,
  homeTarget,
} from "../features/navigation/history";
import type { OpenTarget } from "../features/navigation/targets";
import { openPluginsForRequest } from "./plugin-request-settings";

const marketplace: OpenTarget = {
  version: 1,
  kind: "page",
  pluginId: "example.market",
  pageId: "market",
};
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});
function setup(start: OpenTarget) {
  const history = createMemoryHistory(homeTarget);
  const host = createNavigationController(history);
  cleanups.push(host.dispose, host.attach());
  const nav = host.navigation;
  const show = async (target: OpenTarget) => {
    const opened = nav.open(target);
    host.complete(nav.snapshot().attempt, { status: "opened" });
    await opened;
  };
  const request = async () => {
    const opening = openPluginsForRequest(nav);
    host.complete(nav.snapshot().attempt, { status: "opened" });
    return opening;
  };
  return { nav, show, request, ready: show(start) };
}

it("returns to the page that asked once the request is done", async () => {
  const { nav, request, ready } = setup(marketplace);
  await ready;
  const page = nav.snapshot().entry.id;
  const { status, leave } = await request();
  expect(status).toBe("opened");
  expect(nav.snapshot().entry.target).toMatchObject({ section: "plugins" });
  leave?.();
  expect(nav.snapshot().entry.id).toBe(page);
  expect(nav.snapshot().canGoForward).toBe(false);
});

it.each([
  ["Settings → Plugins", { version: 1, kind: "settings", section: "plugins" }],
  [
    "another Settings section",
    { version: 1, kind: "settings", section: "appearance" },
  ],
] as const)(
  "leaves %s open when the person was already there",
  async (_, target) => {
    const { nav, request, ready } = setup(target);
    await ready;
    const { leave } = await request();
    expect(leave).toBeUndefined();
    expect(nav.snapshot().entry.target.kind).toBe("settings");
  },
);

it("keeps Settings when the person moved on during the review", async () => {
  const { nav, show, request, ready } = setup(marketplace);
  await ready;
  const { leave } = await request();
  await show({ version: 1, kind: "settings", section: "appearance" });
  const moved = nav.snapshot().entry.id;
  leave?.();
  expect(nav.snapshot().entry.id).toBe(moved);
});
