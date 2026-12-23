import { test, expect } from "./fixture.mjs";
import { open } from "./timeline.mjs";

test.use({
  productionBroker: true,
  dmLabels: true,
  soloChannels: ["beta"],
  ownSoloChannels: ["beta"],
  historyCounts: { alpha: 2, beta: 1 },
});

test("header and sidebar menus copy the displayed conversation name", async ({
  page,
  app,
  browserName,
  context,
}) => {
  if (browserName === "chromium")
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    window.copiedNames = [];
    Object.defineProperty(navigator.clipboard, "writeText", {
      value: async (name) => {
        await write(name);
        window.copiedNames.push(name);
      },
    });
  });
  await open(page, app);
  const sidebar = page.getByRole("navigation", { name: "Subscribed channels" });
  const expected = [];
  const copyName = async (name) => {
    const menu = page.getByRole("menu");
    await menu
      .getByRole("menuitem", { name: "Copy name", exact: true })
      .click();
    expected.push(name);
    await expect
      .poll(() => page.evaluate(() => window.copiedNames))
      .toEqual(expected);
  };
  for (const { name, title, headerActions } of [
    {
      name: "Alpha",
      title: "Manage members of Alpha",
      headerActions: "Channel actions",
    },
    {
      name: "Alice Fixture",
      title: "Manage members of Alice Fixture",
      headerActions: "Channel actions",
    },
    {
      name: "Beta",
      title: "Share access to Beta",
      headerActions: "Chat actions",
    },
  ]) {
    const row = sidebar.getByRole("button", { name, exact: true });
    await row.click();
    await expect(
      page.getByRole("button", { name: title, exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: headerActions, exact: true })
      .click();
    await copyName(name);
    await row.click({ button: "right" });
    await copyName(name);
  }
});
