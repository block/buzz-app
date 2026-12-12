import { test, expect } from "./source-fixture.mjs";

const gallery = "/tests/fixtures/message-gallery.html?group=diagrams";
const drawing = "svg[aria-roledescription]";

// Pele grows its zoom viewport to the box its container gives it, so only a
// real layout shows whether zooming uses the whole expanded dialog.
test("zooming an expanded diagram fills the dialog, not the fitted height", async ({
  page,
}) => {
  await page.goto(gallery);
  const message = page.locator('[data-message-id="diagram-wide"]');
  await expect(message.locator(drawing)).toBeVisible();
  await message.getByRole("button", { name: "Expand diagram" }).click();
  const dialog = page.getByRole("dialog", { name: "Mermaid diagram" });
  const diagram = dialog.locator(drawing);
  await expect(diagram).toBeVisible();
  const fitted = await diagram.boundingBox();
  const body = await dialog.locator(".buzz-dialog-body").boundingBox();
  expect(fitted.height).toBeLessThan(body.height / 2);

  await diagram.focus();
  await page.keyboard.press("+");
  await expect
    .poll(async () => (await diagram.boundingBox()).height)
    .toBeGreaterThan(body.height * 0.8);
});
