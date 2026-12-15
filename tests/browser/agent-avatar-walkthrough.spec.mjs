import { test, expect } from "./source-fixture.mjs";

// One continuous recording of the avatar-source flow, paced for people.
test.use({
  video: { mode: "on", size: { width: 960, height: 720 } },
  viewport: { width: 960, height: 720 },
  reducedMotion: "no-preference",
  launchOptions: { slowMo: 250 },
});

// Distinct frames an animated image paints on screen over two seconds.
const frames = async (image) => {
  const seen = new Set();
  for (let i = 0; i < 8; i++) {
    seen.add((await image.screenshot()).toString("base64"));
    await image.page().evaluate(() => new Promise((r) => setTimeout(r, 250)));
  }
  return seen.size;
};

test("walks a creator source from prompt to an animated avatar in use", async ({
  page,
}) => {
  // Serve uploaded media from the tab, where the fixture keeps it.
  await page.route("**/api/relay/*/media?*", async (route) => {
    const target = new URL(route.request().url()).searchParams.get("url");
    const file = await page.evaluate((url) => window.avatarMedia(url), target);
    if (!file) return route.fulfill({ status: 404 });
    const [head, body] = file.split(",");
    await route.fulfill({
      contentType: head.slice(5, head.indexOf(";")),
      body: Buffer.from(body, "base64"),
    });
  });
  // Hold the first animation until its loading state shows.
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  let first = true;
  await page.route("**/attachment-media/gloopie.webp", async (route) => {
    if (first) {
      first = false;
      await held;
    }
    await route.continue();
  });

  await page.goto("/tests/fixtures/agent-avatar-picker.html?creator");
  // Zoom in so the card and the preview read well at video size.
  await page.evaluate(() => {
    document.documentElement.style.zoom = "1.5";
  });
  await page.getByRole("tab", { name: "Creator", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Describe your avatar" })
    .pressSequentially("A cheerful blob", { delay: 90 });
  await page.getByRole("button", { name: "Design 3" }).click();
  await page.getByRole("button", { name: "Design 1" }).click();
  await expect(page.getByRole("button", { name: "Design 1" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.screenshot({ path: test.info().outputPath("1-edit.png") });

  const animate = page.getByRole("button", { name: "Animate" });
  await animate.click();
  await expect(animate).toHaveAttribute("aria-busy", "true");
  release();
  const preview = page.getByRole("img", { name: "Animation preview" });
  await expect(preview).toBeVisible();
  await expect.poll(() => frames(preview)).toBeGreaterThan(3);
  await page.screenshot({ path: test.info().outputPath("2-animating.png") });

  await page.getByRole("button", { name: "Use animation" }).click();
  await expect(page.getByRole("img", { name: "Chosen design" })).toBeVisible();
  // Hold the confirmation so a viewer can read it before Save.
  await page.evaluate(() => new Promise((r) => setTimeout(r, 2500)));

  await page.getByRole("button", { name: "Save", exact: true }).click();
  // The real agent card plays the saved animation once it is on screen.
  const card = page.getByLabel("Agent in use");
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("3-saved.png") });
  const portrait = card.locator('img[src*="/media?"]');
  await expect(portrait).toBeVisible();
  await expect.poll(() => frames(portrait)).toBeGreaterThan(3);
  await page.screenshot({ path: test.info().outputPath("4-in-use.png") });
  // Keep the saved card on screen, still moving, before the clip ends.
  await page.evaluate(() => new Promise((r) => setTimeout(r, 3000)));
});
