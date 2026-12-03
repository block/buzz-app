import { openChannelDetails } from "./channel-details.mjs";
import { test, expect } from "./fixture.mjs";
import {
  closeSettings,
  openPage,
  openSettings,
  selectSettingsSection,
} from "./navigation.mjs";
import { setPluginEnabled } from "./plugin-settings.mjs";

test.use({
  pluginFixtures: true,
  productionBroker: true,
  savedSidebar: true,
  historyCounts: { alpha: 1, beta: 1 },
  channelLabels: { beta: ["fixture.board"] },
  video: "on",
});

// Hold a real pointer drag over a section header; the caller releases it.
async function pull(page, row, section) {
  await row.hover();
  const from = await row.boundingBox();
  const destination = page.locator(
    `[data-sidebar-section="${section}"] summary`,
  );
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  const to = await destination.boundingBox();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
    steps: 8,
  });
  await destination.scrollIntoViewIfNeeded();
  const current = await destination.boundingBox();
  await page.mouse.move(
    current.x + current.width / 2,
    current.y + current.height / 2,
  );
}

test("a labelled channel keeps its native row, opens its plugin view and shows its messages without the plugin", async ({
  page,
  app,
}, info) => {
  await page.goto(app.origin);
  await openPage(page, "Messages");
  const row = (section) =>
    page.locator(
      `[data-sidebar-section="${section}"] [data-channel-id="beta"]`,
    );
  const timeline = page.locator('[data-channel-timeline="beta"]');
  const view = page.getByRole("region", { name: "Board", exact: true });

  // The host row moves between workspaces like any channel's.
  await expect(row("group:work")).toBeVisible();
  await pull(page, row("group:work"), "channels");
  await expect(
    page.locator('[data-sidebar-section="channels"][data-drop-target]'),
  ).toBeVisible();
  await page.mouse.up();
  await expect(row("channels")).toBeVisible();
  await expect(row("group:work")).toHaveCount(0);
  await expect.poll(() => app.report.sidebarPublications?.length ?? 0).toBe(1);
  expect(app.report.sidebarPublications[0].blob.assignments).toEqual({});
  await page.screenshot({ path: info.outputPath("1-moved-row.png") });

  await row("channels").click();
  await expect(
    view.getByRole("heading", { name: "Board for Beta" }),
  ).toBeVisible();
  await expect(row("channels")).toHaveAttribute("aria-current", "page");
  await expect(timeline).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("2-plugin-view.png") });
  // Channel settings open in the host's tab pane beside the view.
  await openChannelDetails(page);
  await expect(
    page.getByRole("tab", { name: "Channel settings", exact: true }),
  ).toBeVisible();
  await expect(view).toBeVisible();
  await page.screenshot({ path: info.outputPath("3-settings-beside.png") });

  await openSettings(page);
  await selectSettingsSection(page, "Manage plugins");
  await setPluginEnabled(page, "Channel view fixture", false);
  await closeSettings(page);
  await row("channels").click();
  await expect(timeline).toBeVisible();
  await expect(view).toHaveCount(0);
  await expect(row("channels")).toHaveAttribute("aria-current", "page");
  await page.screenshot({ path: info.outputPath("4-plugin-disabled.png") });
});
