import { openPluginView } from "./plugin-settings.mjs";
import { expect, test } from "./fixture.mjs";
import { open } from "./timeline.mjs";
import {
  closeSettings,
  openExplorePlugins,
  openPage,
  openSettings,
  showAllPlugins,
} from "./navigation.mjs";

test.use({
  productionBroker: true,
  historyCounts: { alpha: 2 },
  enabledPlugins: ["buzz.community-marketplace"],
});

// The web host can't make plugin network requests, so the page shows the index
// built into this version and says so.
test("Community Marketplace opens from the page list, browses the built-in index and hands installs to the desktop app", async ({
  page,
  app,
}) => {
  await open(page, app);
  await openPage(page, "Community Marketplace");
  await expect(
    page.getByRole("heading", { name: "Community Marketplace", level: 1 }),
  ).toBeVisible();
  const card = page.getByText("Counter playground", { exact: true });
  await expect(card).toBeVisible();
  await expect(
    page.getByText("Showing the index built into this version"),
  ).toBeVisible();
  await page.getByRole("searchbox").fill("shortcut");
  await expect(card).toHaveCount(0);
  await expect(
    page.getByText("Shortcut counter", { exact: true }),
  ).toBeVisible();
  // Installs are handed off to the desktop app, not offered here.
  await expect(page.getByRole("button", { name: "Add to Buzz" })).toHaveCount(
    0,
  );
  await page.getByRole("searchbox").fill("");
  await page
    .getByRole("button", { name: "Details for Counter playground" })
    .click();
  await expect(
    page.getByRole("link", { name: "Open in the Buzz desktop app" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Add to Buzz" })).toHaveCount(
    0,
  );
});

test("the Add your plugin dialog keeps its actions in view in a short window", async ({
  page,
  app,
}) => {
  await open(page, app);
  await openPage(page, "Community Marketplace");
  await page.setViewportSize({ width: 900, height: 400 });
  await page.getByRole("button", { name: "Add your plugin" }).click();
  const dialog = page.getByRole("dialog", { name: "Add your plugin" });
  await expect(dialog).toBeVisible();
  await dialog.locator(".bm-dialog-body").evaluate((body) => {
    const long = document.createElement("p");
    long.textContent = "A long description. ".repeat(400);
    body.append(long);
  });
  const close = dialog
    .getByRole("button", { name: "Close", exact: true })
    .last();
  await expect(close).toBeInViewport({ ratio: 1 });
  const box = await dialog.boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual(400);
  const scroller = await dialog.evaluate(
    (popup) =>
      [popup, ...popup.querySelectorAll("*")].find(
        (element) =>
          element.scrollHeight > element.clientHeight + 1 &&
          /auto|scroll/.test(getComputedStyle(element).overflowY),
      )?.className,
  );
  expect(scroller).toBeTruthy();
  // Chromium 160 can leave the sticky footer a subpixel past the scrollport.
  await expect(dialog.locator(".buzz-dialog-actions")).toBeInViewport({
    ratio: 0.99,
  });
});

test("Explore plugins opens separately from Installed and preserves its visit", async ({
  page,
  app,
}) => {
  await open(page, app);
  await openExplorePlugins(page);
  await expect(
    page
      .getByRole("main")
      .getByRole("heading", { name: "Plugins", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
  await openPluginView(page, "Installed plugins");
  await openPluginView(page, "Explore plugins");
  const panel = page.getByRole("region", {
    name: "Explore plugins",
    exact: true,
  });
  const listing = panel.getByRole("button", {
    name: "Details for Counter playground",
  });
  await listing.click();
  const details = page.getByRole("dialog", { name: "Plugin details" });
  await expect(
    details.getByRole("heading", { name: "Counter playground" }),
  ).toBeVisible();
  await expect(listing).toBeHidden();
  await details.getByRole("button", { name: "Close", exact: true }).click();
  await expect(details).toHaveCount(0);
  await expect(listing).toBeVisible();
  await page.getByRole("button", { name: "Go back", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "Go forward", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Explore plugins", exact: true }),
  ).toBeVisible();
  await openSettings(page);
  await closeSettings(page);
  await expect(
    page
      .getByRole("main")
      .getByRole("heading", { name: "Plugins", exact: true }),
  ).toBeVisible();
});

test("a cold Manage plugins visit keeps the regular sidebar", async ({
  page,
  app,
}) => {
  const target = { version: 1, kind: "settings", section: "plugins" };
  await page.goto(
    `${app.origin}/#buzz=${encodeURIComponent(JSON.stringify(target))}`,
  );
  await expect(
    page
      .getByRole("main")
      .getByRole("heading", { name: "Plugins", exact: true }),
  ).toBeVisible();
  // Pages also appears in the temporary sidebar while channels load.
  await expect(
    page
      .getByRole("navigation", { name: "Subscribed channels" })
      .getByRole("button", { name: "Alpha", exact: true }),
  ).toBeVisible();
  const picker = await showAllPlugins(page);
  await expect(
    picker.getByRole("button", { name: "Explore plugins", exact: true }),
  ).toHaveAttribute("aria-current", "page");
});

test.describe("when Marketplace is off", () => {
  test.use({ enabledPlugins: [] });

  test("enables the bundled Marketplace from Explore plugins", async ({
    page,
    app,
  }) => {
    await open(page, app);
    await openExplorePlugins(page);
    await page
      .getByRole("button", { name: "Enable Community Marketplace" })
      .click();
    await expect(
      page
        .getByRole("region", { name: "Explore plugins", exact: true })
        .getByRole("button", { name: "Details for Counter playground" }),
    ).toBeVisible();
  });
});

test("opens Explore plugins from the narrow sidebar and closes the drawer", async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, app);
  await page
    .getByRole("button", { name: "Show navigation", exact: true })
    .click();
  await openExplorePlugins(page);
  await expect(
    page
      .getByRole("main")
      .getByRole("heading", { name: "Plugins", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Show navigation", exact: true }),
  ).toBeVisible();
});
