import { test, expect } from "./source-fixture.mjs";
import { hoverMessage } from "./message-actions.mjs";
import { watchPageErrors } from "./page-errors.mjs";

test.use({ video: "on" });

test("discovers channel workflow reactions on demand, explains branches and reacts normally", async ({
  page,
}, testInfo) => {
  const errors = watchPageErrors(page);
  await page.route("**/emoji-media/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22"><circle cx="11" cy="11" r="10" fill="purple"/></svg>',
    }),
  );
  await page.goto("/tests/fixtures/emoji.html?reactions&workflow-reactions");
  const reads = () =>
    page.evaluate(() => window.emojiFixture.report.workflowReads);
  expect(await reads()).toEqual([]);
  const root = page
    .locator("[data-message-id]")
    .filter({ hasText: "Historic" });
  const open = async () => {
    await hoverMessage(root);
    await root
      .getByRole("group", { name: "Message actions", includeHidden: true })
      .getByRole("button", { name: "Add reaction", exact: true })
      .click();
    await expect(
      page.locator('em-emoji-picker input[type="search"]'),
    ).toBeFocused();
  };
  const workflowsTab = page.getByRole("tab", {
    name: "Workflows",
    exact: true,
  });
  const emojiTab = page.getByRole("tab", { name: "Emoji", exact: true });
  const openWorkflows = async () => {
    await open();
    await workflowsTab.click();
  };
  await open();
  // Ordinary browsing must not start discovery or add a late-arriving section.
  expect(await reads()).toEqual([]);
  await emojiTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(workflowsTab).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(workflowsTab).toHaveAttribute("aria-selected", "true");
  const choices = page.getByRole("region", { name: "Workflow reactions" });
  const review = choices.getByRole("button", {
    name: "✅: Triage — Review complete",
    exact: true,
  });
  await expect(review).toBeVisible();
  await expect(choices.getByRole("button", { name: /^🛑|^🚩/ })).toHaveCount(0);
  expect(await reads()).toEqual([
    { community: "a", channels: ["11111111-1111-4111-8111-111111111111"] },
  ]);
  const refresh = choices.getByRole("button", {
    name: "Refresh workflow reactions",
    exact: true,
  });
  await refresh.focus();
  await page.keyboard.press("Tab");
  await expect(review).toBeFocused();
  // A neighboring hint can remain mounted during its closing animation.
  await expect(
    page.getByRole("tooltip", {
      name: "✅: Triage — Review complete",
      exact: true,
    }),
  ).toBeVisible();
  // Capture the real picker, not the native desktop or a production community.
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.colorMode = theme;
    }, theme);
    await page.screenshot({
      path: testInfo.outputPath(`workflow-reactions-${theme}.png`),
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(review).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("workflow-reactions-narrow.png"),
  });
  await page.setViewportSize({ width: 1440, height: 950 });
  // Refresh must keep both the old choices and the active keyboard control.
  await page.evaluate(() => window.emojiFixture.holdWorkflows());
  await refresh.focus();
  await refresh.press("Enter");
  try {
    await expect(refresh).toBeFocused();
    await expect(review).toBeVisible();
  } finally {
    await page.evaluate(() => window.emojiFixture.releaseWorkflows());
  }
  await expect(
    page
      .getByRole("dialog", { name: "Emoji picker" })
      .locator('[aria-busy="true"]'),
  ).toHaveCount(0);
  await expect(refresh).toBeFocused();
  await review.focus();
  await review.press("Enter");
  await expect(page.getByRole("dialog", { name: "Emoji picker" })).toHaveCount(
    0,
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.emojiFixture.report.publications
          .filter(({ event }) => event.kind === 7)
          .map(({ event }) => event.content),
      ),
    )
    .toEqual(["✅"]);
  await openWorkflows();
  const celebrate = choices.getByRole("button", {
    name: ":party:: Triage — Celebrate",
    exact: true,
  });
  await expect(celebrate.locator("img")).toBeVisible();
  await celebrate.hover();
  await expect(
    page.getByRole("tooltip", {
      name: ":party:: Triage — Celebrate",
      exact: true,
    }),
  ).toBeVisible();
  await celebrate.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.emojiFixture.report.publications
          .filter(({ event }) => event.kind === 7)
          .map(({ event }) => event.content),
      ),
    )
    .toEqual(["✅", ":party:"]);
  const events = await page.evaluate(() =>
    window.emojiFixture.report.publications.map(({ event }) => event),
  );
  for (const event of events) {
    expect(event.kind).toBe(7);
    expect(event.tags).toContainEqual([
      "h",
      "11111111-1111-4111-8111-111111111111",
    ]);
    expect(event.tags.find(([name]) => name === "e")?.[1]).toBe(
      await root.getAttribute("data-message-id"),
    );
  }
  expect(events.at(-1).tags).toContainEqual([
    "emoji",
    "party",
    "https://a.test/media/1.png",
  ]);
  await page.getByRole("button", { name: "Switch community" }).click();
  await openWorkflows();
  await expect(
    choices.getByRole("button", {
      name: "🎉: Other community — Review complete",
      exact: true,
    }),
  ).toBeVisible();
  await expect(choices.getByRole("button", { name: /Triage/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Switch community" }).click();
  await openWorkflows();
  await expect(review).toBeVisible();
  await page.evaluate(() => window.emojiFixture.disableWorkflow());
  await refresh.focus();
  await refresh.press("Enter");
  await expect(
    page
      .getByRole("dialog", { name: "Emoji picker" })
      .locator('[aria-busy="true"]'),
  ).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await expect(refresh).toBeFocused();
  await expect(
    choices.getByText("No configured workflow reactions."),
  ).toBeVisible();
  await expect(emojiTab).toBeVisible();
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.emojiFixture.failWorkflows(true));
  await openWorkflows();
  await expect(
    page.getByRole("button", { name: "Retry workflow reactions" }),
  ).toBeVisible();
  await expect(emojiTab).toBeVisible();
  await page.evaluate(() => {
    window.emojiFixture.failWorkflows(false);
    window.emojiFixture.holdWorkflows();
  });
  const retry = page.getByRole("button", {
    name: "Retry workflow reactions",
    exact: true,
  });
  await retry.focus();
  await retry.press("Enter");
  try {
    await expect(refresh).toBeFocused();
  } finally {
    await page.evaluate(() => window.emojiFixture.releaseWorkflows());
  }
  await expect(
    page
      .getByRole("dialog", { name: "Emoji picker" })
      .locator('[aria-busy="true"]'),
  ).toHaveCount(0);
  await expect(refresh).toBeFocused();
  // A broad trigger is not an incomplete enumeration and should stay quiet.
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.emojiFixture.anyReactionWorkflow());
  await openWorkflows();
  await expect(
    page
      .getByRole("dialog", { name: "Emoji picker" })
      .locator('[aria-busy="true"]'),
  ).toHaveCount(0);
  await expect(
    choices.getByText("No configured workflow reactions."),
  ).toBeVisible();
  await expect(
    choices.getByText("Some workflow triggers could not be listed."),
  ).toHaveCount(0);
  // A removed custom emoji must be disclosed even when it is the only trigger.
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    window.emojiFixture.onlyCustomWorkflow();
    window.emojiFixture.remove();
  });
  await openWorkflows();
  await expect(
    choices.getByText("Some workflow triggers could not be listed."),
  ).toBeVisible();
  await expect(choices.getByRole("button", { name: /:party:/ })).toHaveCount(0);
  // The missing shortcut must not take away the ordinary reaction picker.
  await emojiTab.click();
  await page.getByRole("searchbox", { name: "Search emoji" }).fill("grinning");
  await page.getByRole("button", { name: "😀", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.emojiFixture.report.publications
          .filter(({ event }) => event.kind === 7)
          .map(({ event }) => event.content),
      ),
    )
    .toEqual(["✅", ":party:", "😀"]);
  expect(errors.unexplained()).toEqual([]);
});

for (const direction of ["bottom", "top"]) {
  test(`keeps aimed ordinary reactions stable after leaving pending discovery (${direction})`, async ({
    page,
  }, testInfo) => {
    const errors = watchPageErrors(page);
    await page.route("**/emoji-media/**", (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22"/>',
      }),
    );
    await page.setViewportSize({ width: 1280, height: 1100 });
    // Each permutation starts with fresh history in this isolated fixture origin.
    await page.addInitScript(() => localStorage.clear());
    for (const [row, emoji] of [
      ["first", "😃"],
      ["lower", "😛"],
    ]) {
      for (const populated of [false, true]) {
        await page.goto(
          "/tests/fixtures/emoji.html?reactions&workflow-reactions",
        );
        await page.locator("main").evaluate((element, direction) => {
          element.style.marginTop = direction === "top" ? "500px" : "20px";
        }, direction);
        await page.evaluate((populated) => {
          if (!populated) window.emojiFixture.disableWorkflow();
          window.emojiFixture.holdWorkflows();
        }, populated);
        const root = page
          .locator("[data-message-id]")
          .filter({ hasText: "Historic" });
        await hoverMessage(root);
        await root
          .getByRole("group", { name: "Message actions", includeHidden: true })
          .getByRole("button", { name: "Add reaction", exact: true })
          .click();
        const popup = page.getByRole("dialog", { name: "Emoji picker" });
        const target = page.getByRole("button", { name: emoji, exact: true });
        try {
          await expect(target).toBeVisible();
          expect(
            await page.evaluate(() => window.emojiFixture.report.workflowReads),
          ).toEqual([]);
          // Start a real delayed read, then return to the ordinary grid before
          // it completes. Neither the late result nor disposing its view may
          // cover a target the user is already aiming at.
          await popup
            .getByRole("tab", { name: "Workflows", exact: true })
            .click();
          await expect(popup.locator('[aria-busy="true"]')).toHaveCount(1);
          await expect
            .poll(() =>
              page.evaluate(
                () => window.emojiFixture.report.workflowReads.length,
              ),
            )
            .toBe(1);
          await popup.getByRole("tab", { name: "Emoji", exact: true }).click();
          // Visibility alone includes a row clipped by Mart's scrollport. Aim
          // only once the target is actionable, before releasing the read.
          await target.click({ trial: true });
          await expect(popup).toHaveAttribute("data-side", direction);
          const box = await target.boundingBox();
          const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          await page.mouse.move(point.x, point.y);
          await page.evaluate(() => window.emojiFixture.releaseWorkflows());
          await expect
            .poll(() =>
              page.evaluate(() => window.emojiFixture.report.workflowResults),
            )
            .toEqual(["a"]);
          await expect(
            popup.getByRole("tab", { name: "Emoji", exact: true }),
          ).toHaveAttribute("aria-selected", "true");
          await expect(
            popup.getByRole("region", { name: "Workflow reactions" }),
          ).toHaveCount(0);
          await page.screenshot({
            path: testInfo.outputPath(
              `workflow-arrived-${direction}-${row}-${populated ? "populated" : "empty"}.png`,
            ),
          });
          // Keep the original pointer, including a lower row that new content could cover.
          await page.mouse.click(point.x, point.y);
          await expect
            .poll(() =>
              page.evaluate(() =>
                window.emojiFixture.report.publications
                  .filter(({ event }) => event.kind === 7)
                  .map(({ event }) => event.content),
              ),
            )
            .toEqual([emoji]);
        } finally {
          await page.evaluate(() => window.emojiFixture.releaseWorkflows());
        }
      }
    }
    expect(errors.unexplained()).toEqual([]);
  });
}
