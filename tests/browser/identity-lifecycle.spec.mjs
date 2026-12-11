import { test, expect } from "./source-fixture.mjs";

test.use({ video: "on" });

test("identity confirmations preserve keyboard focus and remain usable at narrow widths", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/fixtures/identity-lifecycle.html");
  const unpair = page.getByRole("button", {
    name: "Unpair identity",
    exact: true,
  });
  await expect(unpair).toBeVisible();
  for (const [width, height, theme] of [
    [1000, 900, "light"],
    [390, 844, "dark"],
    [390, 844, "light"],
    [1000, 900, "dark"],
  ]) {
    await page.setViewportSize({ width, height });
    await unpair.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).focus();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(unpair).toBeFocused();
    await page
      .getByRole("button", { name: "Permanently retire identity", exact: true })
      .click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await testInfo.attach(`retire-${width}-${theme}`, {
      body: await page.screenshot({
        animations: "disabled",
        path: testInfo.outputPath(`retire-${width}-${theme}.png`),
      }),
      contentType: "image/png",
    });
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page
      .getByRole("button", { name: "Switch theme", exact: true })
      .click();
  }
  await unpair.click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Unpair identity", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Re-pair identity", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Cancel sign-in", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Complete simulated login", exact: true })
    .click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Cancel sign-in", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Publish sign-in event", exact: true })
    .click();
  const relink = page.getByRole("button", {
    name: "Relink local agents",
    exact: true,
  });
  await expect(relink).toBeDisabled();
  await testInfo.attach("local-agent-approval", {
    body: await page.screenshot({
      animations: "disabled",
      path: testInfo.outputPath("local-agent-approval.png"),
    }),
    contentType: "image/png",
  });
  await page.getByRole("checkbox", { name: /^Atlas/ }).check();
  await relink.click();
  await expect(
    page.getByRole("checkbox", { name: /^Atlas/ }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("button", { name: "Relink local agents", exact: true }),
  ).toBeDisabled();
});
