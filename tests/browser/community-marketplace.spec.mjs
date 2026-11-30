import { expect, test } from "./fixture.mjs";
import { open } from "./timeline.mjs";
import { openPage } from "./navigation.mjs";

test.use({
  productionBroker: true,
  historyCounts: { alpha: 2 },
  enabledPlugins: ["buzz.community-marketplace"],
});

// The web host can't make plugin network requests, so the page shows the index
// built into this version and says so.
test("Community Marketplace opens from the page list and browses the built-in index", async ({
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
});

test("the web host keeps browsing and hands installs off to the desktop app", async ({
  page,
  app,
}) => {
  await open(page, app);
  await openPage(page, "Community Marketplace");
  await expect(page.getByRole("button", { name: "Add to Buzz" })).toHaveCount(
    0,
  );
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
