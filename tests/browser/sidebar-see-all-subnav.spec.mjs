import { test, expect } from "./fixture.mjs";
import { open } from "./timeline.mjs";

test.use({ largeSidebar: true, historyCounts: { alpha: 1, beta: 1 } });

test("a clipped sidebar card opens a list of conversations and returns to its place", async ({
  page,
  app,
}) => {
  await open(page, app);
  const list = page.getByRole("navigation", { name: "Subscribed channels" });
  const seeAll = list.getByRole("button", { name: /See all/ }).first();
  await seeAll.scrollIntoViewIfNeeded();
  const scrollTop = await list.evaluate((element) => element.scrollTop);
  await seeAll.click();
  const back = list.getByRole("button", { name: /Back/ });
  await expect(back).toBeFocused();

  const card = back.locator("xpath=ancestor::section");
  const row = card.locator("button[data-channel-id]").last();
  await row.click();
  await expect(row).toHaveAttribute("aria-current", "page");
  await expect(back).toBeVisible();

  await back.focus();
  await page.keyboard.press("Escape");
  await expect(seeAll).toBeFocused();
  await expect(back).toHaveCount(0);
  expect(await list.evaluate((element) => element.scrollTop)).toBe(scrollTop);
});

test("conversation shortcuts and row menus stay within the open card", async ({
  page,
  app,
}) => {
  await open(page, app);
  const list = page.getByRole("navigation", { name: "Subscribed channels" });
  await list
    .getByRole("button", { name: /See all/ })
    .first()
    .click();
  const back = list.getByRole("button", { name: /Back/ });
  const card = back.locator("xpath=ancestor::section");
  const first = card.locator("button[data-channel-id]").first();
  await first.click();
  await expect(first).toHaveAttribute("aria-current", "page");
  for (let step = 0; step < 30; step++) {
    await page.keyboard.press("Alt+ArrowDown");
  }
  const selected = card.locator('button[data-channel-id][aria-current="page"]');
  await expect(first).not.toBeInViewport();
  await expect(selected).toBeInViewport();

  await selected.click({ button: "right" });
  await expect(page.getByRole("menu")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(selected).toBeFocused();
});

test.describe("workspace card", () => {
  test.use({
    largeSidebar: false,
    productionBroker: true,
    savedSidebar: true,
    sortingSidebar: true,
    savedSidebarAssignments: { cedar: "work", maple: "work", willow: "work" },
  });

  test("workspace filters switch between a row limit and activity", async ({
    page,
    app,
  }) => {
    const now = Math.floor(Date.now() / 1000);
    for (const id of ["cedar", "maple"])
      app.append(
        "primary",
        id,
        "Recent workspace activity",
        false,
        true,
        undefined,
        undefined,
        [],
        now,
      );
    await open(page, app);
    const list = page.getByRole("navigation", { name: "Subscribed channels" });
    const showAll = list.getByRole("button", { name: /Show all in Work/ });
    const resize = list.getByRole("separator", { name: "Resize Work" });
    const row = (id) => list.locator(`button[data-channel-id="${id}"]`);
    const filterMenu = async () => {
      await list
        .getByRole("button", { name: "More actions for Work" })
        .press("Enter");
      await page.getByRole("menuitem", { name: "Filter" }).press("ArrowRight");
      return page.getByRole("menu", { name: "Filter Work" });
    };
    const closeFilter = async () => {
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
    };
    await expect(row("willow")).toBeInViewport();
    await expect(showAll).toHaveCount(0);

    await resize.hover();
    const grip = await resize.boundingBox();
    if (!grip) throw new Error("Expected the workspace grip");
    const x = grip.x + grip.width / 2;
    const y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 100, { steps: 8 });
    await page.mouse.up();
    await expect(showAll).toBeVisible();

    let filter = await filterMenu();
    const first = filter.getByRole("menuitemradio", { name: "1 item" });
    await expect(first).toHaveAttribute("aria-checked", "true");
    const day = filter.getByRole("menuitemradio", {
      name: "1 day",
      exact: true,
    });
    await expect(
      filter.getByRole("menuitemradio", { name: "Unreads", exact: true }),
    ).toHaveCount(0);
    await first.press("ArrowUp");
    await expect(
      filter.getByRole("menuitemradio", { name: "All", exact: true }),
    ).toBeFocused();
    await filter
      .getByRole("menuitemradio", { name: "20 items" })
      .press("ArrowDown");
    await expect(day).toBeFocused();
    await page.keyboard.press("Enter");
    await closeFilter();
    await expect(resize).toHaveCount(0);
    await expect(row("cedar")).toBeInViewport();
    await expect(row("maple")).toBeInViewport();
    await expect(row("willow")).toHaveCount(0);

    await showAll.click();
    const back = list.getByRole("button", { name: "Back from Work" });
    await expect(back).toBeFocused();
    await expect(row("willow")).toBeVisible();
    await back.click();
    await expect(showAll).toBeFocused();
    await expect(row("willow")).toHaveCount(0);

    filter = await filterMenu();
    await expect(filter.getByRole("menuitem", { name: "willow" })).toHaveCount(
      0,
    );
    await filter.getByRole("menuitemradio", { name: "Custom…" }).press("Enter");
    const custom = page.getByRole("dialog", { name: "Custom filter" });
    const unit = custom.getByRole("combobox", { name: "Filter by" });
    await unit.click();
    await page.getByRole("option", { name: "Item count", exact: true }).click();
    await custom.getByRole("spinbutton", { name: "Items" }).fill("2");
    await custom.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(custom).toHaveCount(0);
    await expect(resize).toBeVisible();
    await expect(showAll).toBeVisible();

    filter = await filterMenu();
    const customCount = filter.getByRole("menuitemradio", {
      name: "Custom (2 items)",
    });
    await expect(customCount).toHaveAttribute("aria-checked", "true");
    await customCount.press("Enter");
    await unit.click();
    await page
      .getByRole("option", { name: "Active in the last", exact: true })
      .click();
    await custom.getByRole("spinbutton", { name: "Days" }).fill("14");
    await custom.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(custom).toHaveCount(0);
    await expect(resize).toHaveCount(0);

    filter = await filterMenu();
    await expect(
      filter.getByRole("menuitemradio", { name: "Custom (14 days)" }),
    ).toHaveAttribute("aria-checked", "true");
    await filter.getByRole("menuitemradio", { name: "5 items" }).click();
    await closeFilter();
    await expect(row("willow")).toBeInViewport();
    filter = await filterMenu();
    await expect(
      filter.getByRole("menuitemradio", { name: "5 items" }),
    ).toHaveAttribute("aria-checked", "true");
    await filter.getByRole("menuitemradio", { name: "1 item" }).click();
    await closeFilter();
    await expect(resize).toBeVisible();
    await expect(showAll).toBeVisible();
    filter = await filterMenu();
    await expect(
      filter.getByRole("menuitemradio", { name: "1 item" }),
    ).toHaveAttribute("aria-checked", "true");
    await filter
      .getByRole("menuitemradio", { name: "All", exact: true })
      .click();
    await closeFilter();
    await expect(row("willow")).toBeInViewport();
    await expect(showAll).toHaveCount(0);

    await list
      .getByRole("button", { name: "More actions for Work" })
      .press("Enter");
    await page
      .getByRole("menuitem", { name: "Sort", exact: true })
      .press("ArrowRight");
    await expect(
      page.getByRole("menuitemcheckbox", { name: "Unreads first" }),
    ).toBeVisible();
  });

  test("removing a workspace from its page returns to a usable sidebar", async ({
    page,
    app,
  }) => {
    await open(page, app);
    const list = page.getByRole("navigation", { name: "Subscribed channels" });
    const resize = list.getByRole("separator", { name: /Resize Work/ });
    await resize.focus();
    for (let step = 0; step < 4; step++) {
      await page.keyboard.press("ArrowUp");
    }
    await list.getByRole("button", { name: /Show all in Work/ }).click();
    await list.getByRole("button", { name: /More actions for Work/ }).click();
    await page.getByRole("menuitem", { name: /Remove workspace/ }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /Remove workspace/ })
      .click();
    await expect(
      list.getByRole("button", { name: /Back from Work/ }),
    ).toHaveCount(0);
    const reassigned = list.locator('button[data-channel-id="cedar"]');
    await reassigned.click();
    await expect(reassigned).toHaveAttribute("aria-current", "page");
  });
});
