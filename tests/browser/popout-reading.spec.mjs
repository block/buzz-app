import { test } from "./fixture.mjs";
import { expect } from "./playwright-test.mjs";
import { openPage } from "./navigation.mjs";
import { holdReadingFocus, readJournal } from "./reading.mjs";

test.use({
  readState: true,
  productionBroker: true,
  historyCounts: { alpha: 3, beta: 1 },
});

// A conversation window is drawn by main into another document, so its nodes
// come from another realm; reading there must still advance the read marker.
test("reading in a conversation window marks the conversation read", async ({
  page,
  app,
}) => {
  await holdReadingFocus(page);
  await page.goto(app.origin);
  await openPage(page, "Messages");
  await expect(
    page
      .getByRole("heading", { name: "Alpha" })
      .or(page.getByText("Message #Alpha")),
  ).toBeVisible();
  const frontiers = async () =>
    Object.keys((await readJournal(page))?.state.frontiers ?? {});
  expect(await frontiers()).toEqual([]);

  await page
    .getByRole("button", { name: "Channel actions", exact: true })
    .click();
  const [view] = await Promise.all([
    page.context().waitForEvent("page"),
    page
      .getByRole("menuitem", { name: "Open in new window", exact: true })
      .click(),
  ]);
  const row = view.locator("[data-message-id]").last();
  await expect(row).toBeVisible();
  await row.focus();
  await expect.poll(frontiers, { timeout: 15_000 }).not.toEqual([]);
  // The window ends with its opener; close it first so teardown finds it gone.
  await view.close();
});
