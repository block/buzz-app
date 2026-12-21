import { test, expect } from "./source-fixture.mjs";

test("a team's tag previews everyone it named, however many", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 720, height: 560 });
  for (const theme of ["light", "dark"])
    for (const scene of ["members=1", "members=5", "members=32"]) {
      await page.goto(`/tests/fixtures/team-peek.html?${scene}&theme=${theme}`);
      await page.getByRole("button", { name: "Team Spy Kids" }).focus();
      const preview = page.getByRole("dialog", {
        name: "Spy Kids team preview",
      });
      await expect(preview).toBeInViewport({ ratio: 1 });
      // Settled: the card has faded in and its pictures have loaded.
      await expect(preview.locator("img:not([data-loaded])")).toHaveCount(0);
      await preview.evaluate((card) =>
        Promise.all(
          card
            .getAnimations({ subtree: true })
            .filter(
              (animation) =>
                animation.effect?.getComputedTiming().iterations !== Infinity,
            )
            .map((animation) => animation.finished),
        ),
      );
      await page.screenshot({
        path: testInfo.outputPath(`${theme}-${scene.replace(/\W+/g, "-")}.png`),
      });
    }
  // The last of 32 is reachable, and opening it leaves the preview.
  const last = page
    .getByRole("dialog", { name: "Spy Kids team preview" })
    .getByRole("button", { name: /profile$/ })
    .last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await last.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => window.teamPeekOpened)).toHaveLength(1);
});

test("a team stays one chip in the composer, previews on hover and sends as one tag", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/fixtures/mentions.html?teams");
  const input = page.getByRole("textbox", { name: "Message #General" });
  await input.pressSequentially("@the honey");
  await page.getByRole("option", { name: /The Honey Team/ }).click();
  await input.pressSequentially("hello");
  const chip = input.getByRole("img", { name: /^Team The Honey Team/ });
  await expect(chip).toHaveCount(1);
  await chip.hover();
  const preview = page.getByRole("dialog", {
    name: "The Honey Team team preview",
  });
  await expect(preview.getByRole("button", { name: /profile$/ })).toHaveCount(
    2,
  );
  await page.screenshot({ path: testInfo.outputPath("composer.png") });
  // Looking at the team leaves the draft and its caret alone.
  await page.mouse.move(2, 2);
  await expect(preview).toHaveCount(0);
  await expect(input).toBeFocused();
  await page.keyboard.press("Enter");
  const sent = () =>
    page.evaluate(() => {
      const { publications, first, second } = window.mentionFixture;
      const event = publications.find(({ kind }) => kind === 9);
      return (
        event && {
          content: event.content,
          team: event.tags.filter(([name]) => name === "buzz:team"),
          notified: event.tags.filter(([name]) => name === "p").length,
          members: [first, second],
        }
      );
    });
  await expect.poll(sent).toBeTruthy();
  const event = await sent();
  expect(event.content).toBe("@The Honey Team hello");
  expect(event.team).toEqual([
    ["buzz:team", "The Honey Team", ...event.members],
  ]);
  expect(event.notified).toBe(2);
});
