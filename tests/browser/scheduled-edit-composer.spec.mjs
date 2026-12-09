import { fileURLToPath } from "node:url";
import { test, expect } from "./fixture.mjs";
import { openPage } from "./navigation.mjs";

// Editing a scheduled message opens it in its conversation's composer, and
// the draft set aside comes back once the edit is saved.
test.use({ productionBroker: true, scheduledSends: 3, video: "on" });

test("a scheduled message is edited in the composer", async ({ page, app }) => {
  await page.goto(app.origin);
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const composer = page.getByRole("textbox", { name: /^Message/ });
  await composer.click();
  await page.keyboard.type("my unsent draft");

  await openPage(page, "Messages");
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: /^Scheduled/ })
    .click();
  await expect(page.getByText("Scheduled fixture message 1")).toBeVisible();
  await page.getByRole("button", { name: "Message actions" }).nth(1).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();

  await expect(page.getByText(/^Editing message scheduled for /)).toBeVisible();
  const editor = page.getByRole("textbox", { name: /^Message/ });
  await expect(editor).toContainText("Bold");
  await expect(editor).toContainText("Beta");
  await expect(editor).not.toContainText("my unsent draft");
  await editor.press("End");
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" and an edit", { delay: 30 });
  await page.keyboard.press("Enter");

  await expect(page.getByText("Scheduled message updated")).toBeVisible();
  await expect(page.getByText(/^Editing message scheduled for /)).toBeHidden();
  await expect(editor).toContainText("my unsent draft");

  const [published] = app.report.scheduledPublications;
  const inner = JSON.parse(published.content);
  console.log("EDITED", inner.content, JSON.stringify(inner.tags));
  expect(inner.content).toContain("and an edit");
  expect(inner.content).toContain("**Bold**");
  expect(inner.tags).toContainEqual(["h", expect.any(String)]);
  expect(published.tags.find(([key]) => key === "d")?.[1].endsWith("2")).toBe(
    true,
  );

  await openPage(page, "Messages");
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: /^Scheduled/ })
    .click();
  await expect(page.getByText("and an edit")).toBeVisible();
});

test.describe("with an image", () => {
  test.use({ scheduledSends: 4 });

  test("a scheduled image shows in its row and edits as its file", async ({
    page,
    app,
    context,
  }) => {
    await context.route("**/api/relay/primary/media?**", (route) =>
      route.fulfill({
        path: fileURLToPath(
          new URL("../fixtures/attachment-media/portrait.png", import.meta.url),
        ),
        contentType: "image/png",
      }),
    );
    await page.goto(app.origin);
    await openPage(page, "Messages");
    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("button", { name: /^Scheduled/ })
      .click();
    const row = page
      .getByRole("listitem")
      .filter({ hasText: /Sends / })
      .last();
    await expect(row.locator("img").first()).toBeVisible();
    await row.getByRole("button", { name: "Message actions" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();

    await expect(
      page.getByText(/^Editing message scheduled for /),
    ).toBeVisible();
    const editor = page.getByRole("textbox", { name: /^Message/ });
    await expect(editor).not.toContainText("primary.example");
    await expect(
      page.getByRole("button", { name: "Remove photo.png" }),
    ).toBeVisible();
    // A removed file leaves the message; the kept one goes out as it was.
    await page.getByRole("button", { name: "Remove notes.pdf" }).click();
    await editor.click();
    await page.keyboard.type("a caption", { delay: 30 });
    await page.keyboard.press("Enter");
    await expect(page.getByText("Scheduled message updated")).toBeVisible();

    const photo = `https://primary.example/media/${"a".repeat(64)}.png`;
    const [published] = app.report.scheduledPublications;
    const inner = JSON.parse(published.content);
    expect(inner.content).toBe(`a caption\n\n![photo.png](<${photo}>)`);
    expect(inner.tags.filter(([name]) => name === "imeta")).toEqual([
      [
        "imeta",
        `url ${photo}`,
        "m image/png",
        "size 68",
        `x ${"a".repeat(64)}`,
        "filename photo.png",
      ],
    ]);
  });
});
