import { test, expect } from "./playwright-test.mjs";
import { previewFixtures } from "./vite-server.mjs";

let fixtures;
test.beforeAll(async () => {
  fixtures = await previewFixtures(["tests/fixtures/early-audio.html"]);
});
test.afterAll(() => fixtures?.close());

// WebKit drops a recording whose microphone stops before the recorder does,
// so stopping dictation before the call connects must still keep the speech.
test("keeps speech recorded before the call connects when stopped early", {
  tag: "@media-recorder",
}, async ({ page }) => {
  await page.goto(`${fixtures.origin}/tests/fixtures/early-audio.html`);
  await page.waitForFunction(() => !!window.earlyAudioTest);
  // 700 ms is seven 100 ms appends.
  expect(
    await page.evaluate(() => window.earlyAudioTest(700)),
  ).toBeGreaterThanOrEqual(6);
});
