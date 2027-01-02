import { test as appTest } from "./fixture.mjs";
import { expect } from "./playwright-test.mjs";
import { clickSidebarHeadingAction, openPage } from "./navigation.mjs";

const chat = "62000000-0000-4000-8000-000000000001";

appTest.use({
  viewport: { width: 1440, height: 1000 },
  productionBroker: true,
  channelIds: ["alpha", chat],
  channelNames: { alpha: "Alpha", [chat]: "Side chat" },
  soloChannels: [chat],
  ownSoloChannels: [chat],
  historyCounts: { alpha: 1, [chat]: 1 },
});

appTest(
  "Solo in the side window renames its chats and starts new ones there",
  async ({ page, app }) => {
    await page.goto(app.origin);
    await openPage(page, "Messages");
    const sidebar = page.getByRole("navigation", {
      name: "Subscribed channels",
    });
    const solo = sidebar.locator('[data-sidebar-section="solo"]');
    await clickSidebarHeadingAction(
      solo.getByRole("button", { name: "More actions for Solo", exact: true }),
    );
    const [side] = await Promise.all([
      page.context().waitForEvent("page"),
      page
        .getByRole("menuitem", { name: "Show in side window", exact: true })
        .click(),
    ]);
    const sideSolo = side.locator('[data-sidebar-section="solo"]');
    const row = sideSolo.getByRole("button", {
      name: "Side chat",
      exact: true,
    });
    await expect(row).toBeVisible();

    const actions = sideSolo.getByRole("button", {
      name: "Actions for Side chat",
      exact: true,
    });
    await actions.focus();
    await actions.press("Enter");
    await side.getByRole("menuitem", { name: "Rename", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
    const name = side.getByRole("textbox", { name: /name/i });
    await expect(name).toBeFocused();
    await name.fill("Renamed in side");
    await name.press("Enter");
    const renamed = sideSolo.getByRole("button", {
      name: "Renamed in side",
      exact: true,
    });
    await expect(renamed).toBeVisible();
    await renamed.click({ button: "right" });
    await expect(
      side.getByRole("menuitem", { name: "Rename", exact: true }),
    ).toBeVisible();
    await side.keyboard.press("Escape");

    const mainUrl = page.url();
    await clickSidebarHeadingAction(
      sideSolo.getByRole("button", { name: "New Solo chat", exact: true }),
    );
    await expect(side.getByRole("textbox", { name: /message/i })).toBeVisible();
    expect(page.url()).toBe(mainUrl);
  },
);

appTest(
  "a side window belongs to the tab that opened it",
  async ({ page, app }) => {
    await page.goto(app.origin);
    await openPage(page, "Messages");
    // A tab this one opens inherits its sessionStorage, not its side window.
    const [other] = await Promise.all([
      page.context().waitForEvent("page"),
      page.evaluate((origin) => window.open(origin, "_blank"), app.origin),
    ]);
    await other.waitForLoadState();
    await openPage(other, "Messages");
    const sidebar = (tab) =>
      tab.getByRole("navigation", { name: "Subscribed channels" });
    await clickSidebarHeadingAction(
      sidebar(page)
        .locator('[data-sidebar-section="solo"]')
        .getByRole("button", { name: "More actions for Solo", exact: true }),
    );
    const [side] = await Promise.all([
      page.context().waitForEvent("page"),
      page
        .getByRole("menuitem", { name: "Show in side window", exact: true })
        .click(),
    ]);
    await expect(side.locator('[data-sidebar-section="solo"]')).toBeVisible();
    await expect(
      sidebar(page).locator('[data-sidebar-section="side-window"]'),
    ).toBeVisible();
    // The other tab's Solo stays where it is.
    await expect(
      sidebar(other).locator('[data-sidebar-section="solo"]'),
    ).toBeVisible();
    await expect(
      sidebar(other).locator('[data-sidebar-section="side-window"]'),
    ).toHaveCount(0);
  },
);
