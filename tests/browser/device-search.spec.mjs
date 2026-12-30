import { test, expect } from "./fixture.mjs";

// The fixture fails any relay read it doesn't expect, so this also proves the
// device index reads nothing of its own, not even on connect.
test.use({ productionBroker: true });
test("searching this device shows its rows on the key and the relay's below them", async ({
  page,
  app,
}) => {
  await page.goto(app.origin);
  await expect(page.locator("[data-message-id]").first()).toBeVisible();
  app.append("primary", "alpha", "deploy rollback quartz");
  // Only the relay holds this one. Older than the channel's newest, so a
  // refresh of the open channel doesn't bring it to the device either.
  app.append(
    "primary",
    "alpha",
    "relay only quartz",
    false,
    false,
    undefined,
    undefined,
    [],
    1600000000,
  );
  await expect(page.getByText("deploy rollback quartz")).toBeVisible();
  await page.getByRole("button", { name: "Search Buzz", exact: true }).click();
  const input = page.getByRole("combobox", { name: "Search Buzz" });
  const rows = page.locator("[data-search-result]");
  // The relay matches substrings, so only the device finds these letters.
  await input.fill("dplyrlbk");
  await expect(
    rows.filter({ hasText: "deploy rollback quartz" }),
  ).toBeVisible();
  await input.fill("quartz");
  await expect(rows.filter({ hasText: "relay only quartz" })).toBeVisible();
  const texts = await rows.allInnerTexts();
  const at = (text) => texts.findIndex((shown) => shown.includes(text));
  expect(at("relay only quartz")).toBeGreaterThan(at("deploy rollback quartz"));
  expect(
    texts.filter((shown) => shown.includes("deploy rollback")),
  ).toHaveLength(1);
});

test("search reopens on the message just opened, and stays there as more arrive", async ({
  page,
  app,
}) => {
  await page.goto(app.origin);
  await expect(page.locator("[data-message-id]").first()).toBeVisible();
  // Older than the open channel's newest, so only the relay finds them until
  // their channel is opened. Rows of one and two lines, since a long list
  // guesses the height of those it hasn't drawn.
  for (let n = 0; n < 90; n++)
    app.append(
      "primary",
      n % 3 ? "alpha" : "beta",
      `quartz note ${n}${n % 2 ? " and enough more text to wrap".repeat(4) : ""}`,
      false,
      false,
      undefined,
      undefined,
      [],
      1600000000 + n * 60,
    );
  /** While set, the relay's answers to searches wait for it. */
  let held;
  await page.route("**/api/relay/primary/query", async (route) => {
    if (route.request().postData()?.includes('"search"')) await held;
    await route.continue();
  });
  const search = page.getByRole("button", { name: "Search Buzz", exact: true });
  await search.click();
  const input = page.getByRole("combobox", { name: "Search Buzz" });
  await input.fill("quartz");
  const messages = page.getByRole("button", { name: /^Messages/ });
  await messages.click();
  const rows = page.locator("[data-search-result]");
  await expect(rows.filter({ hasText: "quartz note" })).toHaveCount(20);
  const more = rows.filter({ hasText: "Show more messages" });
  for (let n = 0; n < 3; n++) {
    await more.click();
    await expect(more).toBeVisible();
  }
  const before = await rows.allInnerTexts();
  const noteIn = (text) =>
    rows.filter({
      hasText: new RegExp(`${text.match(/quartz note \d+/)[0]}(?!\\d)`),
    });
  const top = async (row) => (await row.boundingBox())?.y;
  /** Opens a message, and comes back to it before and after the relay's
   * answer, touching nothing. */
  const openAndReturn = async (opened) => {
    await opened.scrollIntoViewIfNeeded();
    const at = await top(opened);
    const stays = async () => {
      await expect(opened).toHaveAttribute("aria-selected", "true");
      await expect
        .poll(async () => Math.abs((await top(opened)) - at))
        .toBeLessThan(3);
    };
    await opened.click();
    await expect(input).toBeHidden();
    await expect(
      page
        .locator("[data-message-id]")
        .filter({ hasText: "quartz note" })
        .first(),
    ).toBeVisible();
    let release;
    held = new Promise((resolve) => {
      release = resolve;
    });
    await search.click();
    await expect(messages).toHaveAttribute("aria-pressed", "true");
    await stays();
    const local = await rows.allInnerTexts();
    release();
    // Every page read before is back, more than are drawn at once.
    await expect(opened).toHaveAttribute("aria-setsize", /^[6-9]\d$/);
    await stays();
    return local;
  };
  const local = await openAndReturn(noteIn(before[13]));
  expect(local.slice(0, 20)).toEqual(before.slice(0, 20));
  // Again from the long list, whose rows above are not on this device.
  await page.mouse.move(500, 500);
  await page.mouse.wheel(0, 3000);
  const deep = noteIn("quartz note 76");
  await expect(deep).toBeInViewport();
  await openAndReturn(deep);
});
