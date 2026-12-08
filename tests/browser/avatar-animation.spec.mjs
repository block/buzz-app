import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { cleanWebp } from "../../src/features/messages/image-metadata.ts";
import { test, expect } from "./source-fixture.mjs";

const animationPath = fileURLToPath(
  new URL("../fixtures/attachment-media/animated.webp", import.meta.url),
);
const thumbnailPath = fileURLToPath(
  new URL("../fixtures/attachment-media/profile.webp", import.meta.url),
);
// The source fixture carries nested metadata; real uploads prepare it first.
const animationBytes = Buffer.from(
  await cleanWebp(
    new Uint8Array(readFileSync(animationPath)),
    true,
  ).arrayBuffer(),
);
const thumbnailUrl = "**/api/relay/**.thumb.webp";
const originalUrl = /\/api\/relay\/.*[a-f\d]{64}\.webp$/;

// A real browser must decode the uploaded original and both fallback states.
for (const hasThumbnail of [true, false]) {
  test(`plays a responding avatar and restores ${hasThumbnail ? "the still" : "initials"} with Reduce Motion`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.route(thumbnailUrl, (route) =>
      route.fulfill(
        hasThumbnail
          ? { path: thumbnailPath, contentType: "image/webp" }
          : { status: 404 },
      ),
    );
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    let originalRequests = 0;
    await page.route(originalUrl, async (route) => {
      originalRequests++;
      await held;
      await route.fulfill({ body: animationBytes, contentType: "image/webp" });
    });
    const thumbnailResponse = page.waitForResponse(thumbnailUrl);
    await page.goto("/tests/fixtures/avatar-animation.html");
    const avatar = page.getByRole("img", { name: "Responding agent" });
    const still = avatar.locator('img[src$=".thumb.webp"]');
    const initials = avatar.getByText("A", { exact: true });
    const animation = avatar.locator('img[src^="blob:"]');
    const fallback = hasThumbnail ? still : initials;
    expect((await thumbnailResponse).status()).toBe(hasThumbnail ? 200 : 404);
    if (hasThumbnail) {
      await expect
        .poll(() => still.evaluate((image) => image.naturalWidth))
        .toBeGreaterThan(0);
      await expect(initials).toHaveCount(0);
    } else {
      await expect(still).toHaveCount(0);
    }
    await expect(fallback).toBeVisible();
    expect(originalRequests).toBe(0);

    const originalRequested = page.waitForRequest(originalUrl);
    try {
      await page.getByRole("button", { name: "Start response" }).click();
      expect((await originalRequested).resourceType()).toBe("fetch");
      await expect(animation).toHaveCount(0);
      await expect(fallback).toBeVisible();
    } finally {
      release();
    }

    await expect
      .poll(() => animation.evaluate((image) => image.naturalWidth))
      .toBeGreaterThan(0);
    await expect(animation).toBeVisible();
    await expect(fallback).toBeHidden();
    if (hasThumbnail) await expect(still).toHaveCount(1);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(animation).toHaveCount(0);
    await expect(fallback).toBeVisible();
  });
}
