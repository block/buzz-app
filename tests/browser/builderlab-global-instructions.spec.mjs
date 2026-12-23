import { test as base, expect } from "./fixture.mjs";
import { fakeBuilderlab } from "./builderlab-fake.mjs";
import { openSettings, selectSettingsSection } from "./navigation.mjs";

const test = base;
test.use({
  productionBroker: true,
  builderlabLogin: true,
  developmentReact: true,
  historyCounts: { alpha: 0, beta: 0 },
  savedCommunities: ["primary"],
});

async function openInstructions(page, app) {
  await page.goto(app.origin);
  await openSettings(page);
  await selectSettingsSection(page, "Builderlab");
  await page
    .getByRole("button", { name: "Open Remote agents", exact: true })
    .click();
  await page.getByRole("tab", { name: "Instructions", exact: true }).click();
  return page.getByRole("textbox", { name: "Global instructions" });
}

test("edits, imports and saves global instructions that persist across a reload", async ({
  page,
  app,
}, info) => {
  const server = await fakeBuilderlab(page);
  const box = await openInstructions(page, app);
  await expect(box).toHaveValue("Always cite sources.");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toHaveCount(0);

  await box.fill("Always cite sources.\nBe brief.");
  await expect(save).toBeVisible();
  await save.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("instructions-tab.png") });

  // Import replaces the draft with the file's text.
  await page.getByLabel("Instructions file").setInputFiles({
    name: "AGENTS.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Team rules\nPrefer small PRs."),
  });
  await expect(box).toHaveValue("# Team rules\nPrefer small PRs.");

  await save.click();
  await expect(save).toHaveCount(0);
  expect(server.saves).toEqual([
    { settings: { global_instructions: "# Team rules\nPrefer small PRs." } },
  ]);

  await expect(await openInstructions(page, app)).toHaveValue(
    "# Team rules\nPrefer small PRs.",
  );
});
