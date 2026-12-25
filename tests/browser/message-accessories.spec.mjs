import { test, expect } from "./fixture.mjs";
import { open, settle } from "./timeline.mjs";

test.use({
  pluginFixtures: true,
  readState: true,
  historyCounts: { alpha: 3, beta: 0 },
});

// Browser-only: whether a plugin's flex basis can squeeze the message above it
// is real flex layout, which jsdom does not compute.
test("a message accessory with a full flex basis stays below a Compact message's text", async ({
  page,
  app,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("buzz-message-density.v1", "compact");
    localStorage.setItem(
      "buzzodz.plugins.v1",
      JSON.stringify({
        version: 3,
        enabled: { "fixture.message-accessory": true },
      }),
    );
  });
  await page.setViewportSize({ width: 900, height: 800 });
  await open(page, app);
  // The group's first message carries the avatar, and is taller than it.
  const first = app.histories.get("primary/alpha")[0];
  const reply = app.append(
    "primary",
    "alpha",
    "A reply",
    true,
    false,
    first.id,
  );
  app.threadSummary(first.id, [reply.pubkey], 1);
  const row = page.locator(
    `[data-channel-timeline] [data-message-id="${first.id}"]`,
  );
  await expect(row.locator('[class*="messageAvatar"]')).toHaveCount(1);
  await expect(row.locator("[data-thread-summary]")).toBeVisible();
  await expect(row.locator("[data-fixture-message-accessory]")).toBeVisible();
  await settle(page);
  const boxes = await row.evaluate((node) => {
    const box = (selector) =>
      node.querySelector(selector).getBoundingClientRect();
    return {
      text: box("[data-message-action-anchor]").bottom,
      summary: box("[data-thread-summary]").top,
      summaryEnd: box("[data-thread-summary]").bottom,
      accessory: box("[data-fixture-message-accessory]").top,
    };
  });
  expect(boxes.summary).toBeGreaterThanOrEqual(boxes.text);
  expect(boxes.accessory).toBeGreaterThanOrEqual(boxes.summaryEnd);
});
