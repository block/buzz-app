import { test, expect } from "./fixture.mjs";
import { open } from "./timeline.mjs";

test.use({
  productionBroker: true,
  dmLabels: true,
  soloChannels: ["beta"],
  sendChannels: ["dm-peer"],
  historyCounts: { alpha: 1, beta: 1 },
});

// Browser-only: the real relay rosters, the modal's focus and Escape, and the
// send that follows. Wording and roster rules live in inaccessible-links.test.ts.
test("a link the other person in a DM can't open asks before sending, and Escape keeps the draft", async ({
  page,
  app,
}) => {
  await open(page, app);
  await page
    .getByRole("navigation", { name: "Subscribed channels" })
    .locator('[data-channel-id="dm-peer"]')
    .click();
  const conversation = page.getByRole("article", {
    name: "Conversation",
    exact: true,
  });
  const composer = conversation.getByRole("textbox", { name: /^Message / });
  const text = "Notes are in buzz://channel/beta";
  const sent = () =>
    app.histories
      .get("primary/dm-peer")
      .some(
        (event) =>
          event.kind === 9 && event.content.includes("buzz://channel/beta"),
      );
  await composer.fill(text);
  await composer.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: "Some people here can't open your link",
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("isn't in");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // The composer shows the link as the chat's name.
  await expect(composer).toHaveText("Notes are in Beta");
  await expect(composer).toBeFocused();
  expect(sent()).toBe(false);

  await composer.press("Enter");
  await dialog.getByRole("button", { name: "Send anyway" }).click();
  await expect.poll(sent).toBe(true);
  await expect(dialog).toBeHidden();
});
