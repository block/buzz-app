import { test, expect } from "./fixture.mjs";
import { readJournal } from "./reading.mjs";
import { open } from "./timeline.mjs";

// What the card covers, and which layer takes a click, need real layout and
// hit testing, which a DOM emulator cannot exercise.
test.use({
  productionBroker: true,
  messagesLeftTour: true,
  viewport: { width: 700, height: 800 },
});

const tour = (page) =>
  page.getByRole("dialog", { name: "What’s new in conversations" });

test.describe("reading", () => {
  test.use({ readState: true, historyCounts: { alpha: 12, beta: 1 } });

  test("a message behind the card is read only once the card closes", async ({
    page,
    app,
  }) => {
    await page.clock.install();
    await open(page, app);
    await expect(tour(page)).toBeVisible();
    const composer = page.getByRole("textbox", { name: /^Message/ });
    await composer.click();
    const message = app.append("primary", "alpha", "Hi", true, false);
    const row = page.locator(`[data-message-id="${message.id}"]`);
    await expect(row).toBeInViewport({ ratio: 1 });
    const [card, covered] = await Promise.all([
      tour(page).boundingBox(),
      row.boundingBox(),
    ]);
    expect(card.y).toBeLessThan(covered.y + covered.height);
    expect(card.y + card.height).toBeGreaterThan(covered.y);
    const frontier = async () =>
      (await readJournal(page))?.state.frontiers.alpha ?? 0;
    // Well past the time a row in view takes to be read.
    await page.clock.runFor(1_000);
    expect(await frontier()).toBeLessThan(message.created_at);

    await tour(page).getByRole("button", { name: "Got it" }).click();
    await expect(tour(page)).toBeHidden();
    await composer.click();
    await expect.poll(frontier).toBe(message.created_at);
  });
});

test.describe("sheets", () => {
  test.use({ scheduledSends: 2 });

  test("the card steps aside for Scheduled messages and returns after it", async ({
    page,
    app,
  }) => {
    await open(page, app);
    await expect(tour(page)).toBeVisible();
    await page.locator("[data-scheduled-bar]").getByRole("button").click();
    const sheet = page.getByRole("dialog", { name: "Scheduled messages" });
    await expect(sheet).toBeVisible();
    await expect(tour(page)).toBeHidden();
    await sheet
      .getByRole("button", { name: "Message actions" })
      .first()
      .click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toBeHidden();
    await expect(tour(page)).toBeVisible();
  });
});
