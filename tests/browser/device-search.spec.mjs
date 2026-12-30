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

test("search reopens on the message just opened, in the same list", async ({
  page,
  app,
}) => {
  await page.goto(app.origin);
  await expect(page.locator("[data-message-id]").first()).toBeVisible();
  // Older than the open channel's newest, so only the relay finds them until
  // their channel is opened.
  for (let n = 0; n < 40; n++)
    app.append(
      "primary",
      n % 3 ? "alpha" : "beta",
      `quartz note ${n}`,
      false,
      false,
      undefined,
      undefined,
      [],
      1600000000 + n * 60,
    );
  const search = page.getByRole("button", { name: "Search Buzz", exact: true });
  await search.click();
  const input = page.getByRole("combobox", { name: "Search Buzz" });
  await input.fill("quartz");
  const messages = page.getByRole("button", { name: /^Messages/ });
  await messages.click();
  const rows = page.locator("[data-search-result]");
  await expect(rows.filter({ hasText: "quartz note" })).toHaveCount(20);
  const before = await rows.allInnerTexts();
  const opened = rows.nth(13);
  await opened.scrollIntoViewIfNeeded();
  await opened.click();
  await expect(input).toBeHidden();
  await expect(
    page
      .locator("[data-message-id]")
      .filter({ hasText: "quartz note" })
      .first(),
  ).toBeVisible();

  await search.click();
  await expect(messages).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await rows.allInnerTexts()).slice(0, before.length))
    .toEqual(before);
  await expect(opened).toHaveAttribute("aria-selected", "true");
  await expect(opened).toBeInViewport();
});
