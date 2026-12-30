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

test("search reopens on the message just opened, with the same messages around it", async ({
  page,
  app,
}) => {
  await page.goto(app.origin);
  await expect(page.locator("[data-message-id]").first()).toBeVisible();
  // Older than the open channel's newest, so only the relay finds them until
  // their channel is opened. Rows of one and two lines differ in height.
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
  let searches = 0;
  page.on("request", (request) => {
    if (
      request.url().endsWith("/api/relay/primary/query") &&
      request.postData()?.includes('"search"')
    )
      searches++;
  });
  const search = page.getByRole("button", { name: "Search Buzz", exact: true });
  await search.click();
  const input = page.getByRole("combobox", { name: "Search Buzz" });
  await input.fill("quartz");
  const messages = page.getByRole("button", { name: /^Messages/ });
  await messages.click();
  const rows = page.locator("[data-search-result]");
  const notes = rows.filter({ hasText: "quartz note" });
  const more = rows.filter({ hasText: "Show more messages" });
  for (const count of [20, 40, 60]) {
    await expect(notes).toHaveCount(count);
    await more.click();
  }
  await expect(notes).toHaveCount(80);
  const before = await rows.allInnerTexts();
  const asked = searches;
  // Near the top, then deep among messages this device had not received.
  for (const [index, scroll] of [
    [3, -10_000],
    [78, 10_000],
  ]) {
    const opened = notes.nth(index);
    // A reopened search holds its place until someone scrolls, which only
    // the wheel does: a scripted scroll is put back.
    await page.mouse.move(500, 500);
    await page.mouse.wheel(0, scroll);
    await expect(opened).toBeInViewport({ ratio: 1 });
    await opened.scrollIntoViewIfNeeded();
    const at = (await opened.boundingBox())?.y;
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
    await expect(opened).toHaveAttribute("aria-selected", "true");
    expect(await rows.allInnerTexts()).toEqual(before);
    await expect
      .poll(async () => Math.abs((await opened.boundingBox())?.y - at))
      .toBeLessThan(3);
  }
  expect(searches).toBe(asked);
});
