import { test, expect } from "./fixture.mjs";
import { open } from "./timeline.mjs";

test.use({ video: "on", historyCounts: { alpha: 1, beta: 1 } });

test("hold Control to navigate the sidebar and use an open menu", async ({
  page,
  app,
}) => {
  await open(page, app);
  const badges = page.locator("[data-action-key-hint] kbd");
  async function choose(control) {
    await page.keyboard.down("Control");
    await expect(badges.first()).toBeVisible();
    const number = await control.evaluate((el) => {
      for (const kbd of document.querySelectorAll(
        "[data-action-key-hint] kbd",
      )) {
        const rect = kbd.parentElement.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.x + rect.width / 2,
          rect.y + rect.height / 2,
        );
        if (el.contains(hit)) return kbd.dataset.binding;
      }
    });
    expect(number).toBeTruthy();
    for (const digit of number) await page.keyboard.press(digit);
    await page.keyboard.up("Control");
    await expect(badges).toHaveCount(0);
  }

  await page.keyboard.down("Control");
  await expect(badges.first()).toBeVisible();
  await page.keyboard.up("Control");
  await expect(badges).toHaveCount(0);
  await choose(page.locator('button[data-channel-id="beta"]').first());
  await expect(
    page.getByRole("textbox", { name: "Message #Beta", exact: true }),
  ).toBeVisible();
  await choose(
    page.getByRole("button", { name: "Channel actions", exact: true }),
  );
  const details = page.getByRole("menuitem", {
    name: "View channel details",
    exact: true,
  });
  await expect(details).toBeVisible();
  await choose(details);
  await expect(details).toHaveCount(0);
  await expect(
    page.getByRole("complementary", {
      name: "Channel settings",
      exact: true,
    }),
  ).toBeVisible();
});
