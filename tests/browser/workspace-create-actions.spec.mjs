import { expect, test } from "./fixture.mjs";
import { openPage } from "./navigation.mjs";

test.use({
  productionBroker: true,
  pluginFixtures: true,
  savedSidebar: [{ id: "laptop", name: "Laptop", order: 1 }],
});

// The section's top with room for the tooltip above and the menu beside it.
const around = async (section, menu) => {
  const box = await section.boundingBox();
  if (!box) throw new Error("Missing workspace section");
  return {
    x: box.x - 8,
    y: box.y - 32,
    width: box.width + 16 + (menu ? 220 : 0),
    height: menu ? 290 : 120,
  };
};

test("a plugin's preferred create action leads a workspace heading and its menu", async ({
  page,
  app,
}, testInfo) => {
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    // Without the fixture's contribution the heading keeps New chat first.
    for (const [state, query, first] of [
      ["before", "", "New chat"],
      ["after", "?workspace-create", "New task"],
    ]) {
      await page.goto(`${app.origin}/${query}`);
      await openPage(page, "Messages");
      const work = page.locator('[data-sidebar-section="group:work"]');
      const primary = work.getByRole("button", {
        name: `${first} in Work`,
        exact: true,
      });
      await primary.focus();
      await expect(primary).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`${state}-${colorScheme}.png`),
        animations: "disabled",
        clip: await around(work, false),
      });
      await work
        .getByRole("button", { name: "New options in Work", exact: true })
        .click();
      await expect(page.getByRole("menuitem")).toHaveText([
        ...(state === "after" ? ["New task"] : []),
        "New chat",
        "New channel",
        "New DM",
      ]);
      await page.screenshot({
        path: testInfo.outputPath(`${state}-menu-${colorScheme}.png`),
        animations: "disabled",
        clip: await around(work, true),
      });
      await page.keyboard.press("Escape");
    }
  }
  await page
    .locator('[data-sidebar-section="group:work"]')
    .getByRole("button", { name: "New task in Work", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.fixtureWorkspaceCreateRuns))
    .toEqual(["work"]);
});
