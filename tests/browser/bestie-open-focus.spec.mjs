import { test, expect } from "./source-fixture.mjs";

// Go to Plugins twice opens the Bestie DM through the app's own navigation.
// The shell binds the page request after the page renders, and the Bestie page
// can read its saved choice later still; either may come first. Typing lands in the DM only while focus
// stays where the open left it.
const fixture = "/tests/fixtures/bestie-open-focus.html";
const composerOf = (page) =>
  page.getByRole("textbox", { name: "Message Bestie" });
const bestieRow = (page) => page.getByRole("button", { name: /^Bestie/ });
const sidebarSearch = (page) =>
  page.getByRole("textbox", { name: "Sidebar search" });
const conversationTab = (page) =>
  page
    .getByRole("tablist", { name: "Bestie conversation tabs" })
    .getByRole("tab", { name: "Bestie", exact: true });

async function goToBestie(page) {
  await page.keyboard.press("ControlOrMeta+d");
  await expect(bestieRow(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+d");
}

// The new editor's effects run before focus is checked.
const settle = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );

test("a fresh open types in the DM once the shell binds its request", async ({
  page,
}) => {
  await page.goto(fixture);
  await page.getByRole("textbox", { name: "Note" }).click();
  await goToBestie(page);
  // No wait: the first keys after the open belong to the DM.
  await page.keyboard.type("hello");
  await expect(composerOf(page)).toHaveText("hello");
  await expect(composerOf(page)).toBeFocused();
});

test.describe("opened again over a main-pane tab", () => {
  test.use({ threadPlacement: "main" });

  test("a thread tab: typing returns to the DM and both drafts stay", async ({
    page,
  }) => {
    await page.goto(`${fixture}?bestie`);
    const composer = composerOf(page);
    await composer.fill("Main draft");
    await page
      .getByRole("button", { name: "View thread: 1 reply" })
      .first()
      .click();
    const threadTab = page.getByRole("tab", {
      name: "Planning the day",
      exact: true,
    });
    await expect(threadTab).toHaveAttribute("aria-selected", "true");
    // Back on the plain DM, the thread is chosen again from the tab strip:
    // no address names it, so only the reopen brings the conversation forward.
    await bestieRow(page).click();
    await expect(conversationTab(page)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await threadTab.click();
    await expect(threadTab).toHaveAttribute("aria-selected", "true");
    const reply = page.getByRole("textbox", { name: "Reply to thread" });
    await reply.fill("Reply draft");
    await expect(composer).not.toBeVisible();
    await sidebarSearch(page).click();
    await goToBestie(page);
    await page.keyboard.type("!");
    await expect(composer).toHaveText("Main draft!");
    await expect(conversationTab(page)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await threadTab.click();
    await expect(reply).toHaveText("Reply draft");
  });

  test("a profile tab: typing returns to the DM and its draft stays", async ({
    page,
  }) => {
    await page.goto(`${fixture}?bestie`);
    const composer = composerOf(page);
    await composer.fill("Main draft");
    await page.getByRole("link", { name: "View profile" }).focus();
    await page.keyboard.press("Enter");
    const profileTab = page.getByRole("tab", { name: "Profile", exact: true });
    // A panel opened during the visit takes the keyboard to its tab.
    await expect(profileTab).toBeFocused();
    await page.keyboard.press("Alt+Shift+ArrowLeft");
    await expect(
      page
        .getByRole("tablist", { name: "Bestie conversation tabs" })
        .getByRole("tab", { name: "Profile", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(composer).not.toBeVisible();
    const note = page.getByRole("textbox", { name: "Profile note" });
    await note.fill("Profile draft");
    await sidebarSearch(page).click();
    await goToBestie(page);
    await page.keyboard.type("!");
    await expect(composer).toHaveText("Main draft!");
    await expect(conversationTab(page)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await profileTab.click();
    await expect(note).toHaveValue("Profile draft");
  });
});

// A modal dialog over the page. One animating closed is marked as ending; a
// retained one is kept inert and hidden.
const openModal = (page, state = "open") =>
  page.evaluate((state) => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Fixture dialog");
    if (state === "closing") dialog.setAttribute("data-ending-style", "");
    const holder = document.createElement("div");
    if (state === "retained") {
      holder.inert = true;
      holder.setAttribute("aria-hidden", "true");
    }
    holder.append(dialog);
    document.body.append(holder);
  }, state);

test.describe("the Bestie page waiting for the saved choice", () => {
  async function openReading(page) {
    await page.goto(`${fixture}?account`);
    await page.getByRole("textbox", { name: "Note" }).click();
    await goToBestie(page);
    await expect(page.getByText("Reading your saved choice.")).toBeVisible();
    await expect(page.locator("#main-content")).toBeFocused();
  }
  async function finishReading(page) {
    await page.evaluate(() => window.bestieFixture.finishReadingBestie());
    await expect(composerOf(page)).toBeVisible();
    await settle(page);
  }

  test("types in the DM when nothing moved focus meanwhile", async ({
    page,
  }) => {
    await openReading(page);
    await finishReading(page);
    await expect(composerOf(page)).toBeFocused();
  });

  for (const [state, dialog] of [
    ["closing", "animating closed"],
    ["retained", "kept hidden"],
  ]) {
    test(`types in the DM past a dialog ${dialog}`, async ({ page }) => {
      await openReading(page);
      await openModal(page, state);
      await finishReading(page);
      await page.keyboard.type("hello");
      await expect(composerOf(page)).toHaveText("hello");
    });
  }

  test("leaves the keys alone after a press on the notice", async ({
    page,
  }) => {
    await openReading(page);
    await page.getByText("Reading your saved choice.").click();
    await expect(page.locator("#main-content")).toBeFocused();
    await finishReading(page);
    await expect(composerOf(page)).not.toBeFocused();
    await expect(page.locator("#main-content")).toBeFocused();
  });

  test("leaves the keys alone after the window lost focus", async ({
    page,
  }) => {
    await openReading(page);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await finishReading(page);
    await expect(page.locator("#main-content")).toBeFocused();
  });

  test("leaves the keys alone after a field clicked meanwhile has gone", async ({
    page,
  }) => {
    await openReading(page);
    await sidebarSearch(page).click();
    await page.evaluate(() => window.bestieFixture.dismissSidebarSearch());
    await expect(page.locator("body")).toBeFocused();
    await finishReading(page);
    await expect(page.locator("body")).toBeFocused();
  });
});

test.describe("a side-pane tab saved in the DM", () => {
  const sideTab = (page) =>
    page
      .getByRole("tablist", { name: "Bestie panel tabs" })
      .getByRole("tab", { selected: true });
  const openers = {
    thread: (page) =>
      page.getByRole("button", { name: "View thread: 1 reply" }).first(),
    profile: (page) => page.getByRole("link", { name: "View profile" }),
  };

  // The registered Bestie page, as the app shows it, with a draft and a side
  // tab opened from the keyboard, then another page.
  async function leaveWith(page, panel) {
    await page.goto(`${fixture}?bestie&account`);
    await page.evaluate(() => window.bestieFixture.finishReadingBestie());
    await composerOf(page).fill("draft");
    await openers[panel](page).focus();
    await page.keyboard.press("Enter");
    if (panel === "profile")
      // Opened during the visit: the keyboard goes to its tab.
      await expect(sideTab(page)).toBeFocused();
    else await expect(sideTab(page)).toBeVisible();
    await page.getByRole("button", { name: "Notes", exact: true }).click();
    await page.getByRole("textbox", { name: "Note" }).click();
  }

  for (const panel of Object.keys(openers)) {
    for (const via of ["shortcut", "row"]) {
      test(`a ${panel}: opening the DM by its ${via} types in its draft`, async ({
        page,
      }) => {
        await leaveWith(page, panel);
        if (via === "row") await bestieRow(page).click();
        else await goToBestie(page);
        await page.keyboard.type("!");
        await expect(composerOf(page)).toHaveText("draft!");
        await expect(sideTab(page)).toBeVisible();
      });
    }

    test(`a ${panel}: Back to the DM returns the keyboard to its pane`, async ({
      page,
    }) => {
      await leaveWith(page, panel);
      await page.evaluate(() => window.bestieFixture.back());
      if (panel === "profile") await expect(sideTab(page)).toBeFocused();
      // A thread's address also reveals its message, which can take the
      // keyboard from the tab: either is in the thread's side pane.
      else
        await expect
          .poll(() =>
            page.evaluate(() => {
              const { messageId } = window.bestieFixture.target().route.params;
              const pane = document
                .querySelector(
                  '[role="tablist"][aria-label="Bestie panel tabs"]',
                )
                ?.closest(".panel");
              const at = document.activeElement;
              if (!pane?.contains(at)) return "outside the side pane";
              if (at.matches('[role="tab"][aria-selected="true"]'))
                return "selected tab";
              return at.matches(`[data-message-id="${messageId}"]`)
                ? "addressed message"
                : "elsewhere in the pane";
            }),
          )
          .toMatch(/^(selected tab|addressed message)$/);
      await page.keyboard.type("!");
      await expect(composerOf(page)).toHaveText("draft");
    });
  }

  test("Back to the DM leaves the keyboard with a field clicked meanwhile", async ({
    page,
  }) => {
    await leaveWith(page, "profile");
    await page.evaluate(() => window.bestieFixture.back());
    await sidebarSearch(page).click();
    await page.keyboard.type("q");
    await expect(sidebarSearch(page)).toHaveValue("q");
    await expect(sideTab(page)).toBeVisible();
  });

  test("Back to the DM leaves the keyboard to a dialog open over it", async ({
    page,
  }) => {
    await leaveWith(page, "profile");
    // The dialog has not yet moved focus into itself.
    await openModal(page);
    await page.evaluate(() => window.bestieFixture.back());
    await expect(sideTab(page)).toBeVisible();
    await settle(page);
    await expect(sideTab(page)).not.toBeFocused();
  });
});

test("Back after a refused Plugins row open returns to the DM and its draft", async ({
  page,
}) => {
  await page.goto(`${fixture}?bestie`);
  const composer = composerOf(page);
  await composer.fill("Keep my Bestie draft");
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await page.getByRole("textbox", { name: "Note" }).click();
  const attempt = await page.evaluate(() => {
    window.bestieFixture.refuseNextBestieOpen();
    return window.bestieFixture.attempt();
  });
  await page.keyboard.press("ControlOrMeta+d");
  await expect(bestieRow(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.bestieFixture.refusals))
    .toBe(1);
  expect(await page.evaluate(() => window.bestieFixture.attempt())).toBe(
    attempt,
  );
  await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
  await page.evaluate(() => window.bestieFixture.back());
  await expect(composer).toHaveText("Keep my Bestie draft");
});

test.describe("Go to Plugins", () => {
  const note = (page) => page.getByRole("textbox", { name: "Note" });
  const keysShown = (page) => page.locator("#shell-plugin-keys-hint");

  test("Escape returns to the Bestie editor and its draft", async ({
    page,
  }) => {
    await page.goto(`${fixture}?bestie`);
    const composer = composerOf(page);
    await composer.click();
    await page.keyboard.type("first");
    await page.keyboard.press("ControlOrMeta+d");
    await expect(bestieRow(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(composer).toBeFocused();
    await page.keyboard.type(" second");
    await expect(composer).toHaveText("first second");
  });

  test("a hidden sidebar is shown, its first row focused and numbered; Escape hides it", async ({
    page,
  }) => {
    await page.goto(`${fixture}?collapsible`);
    await page.getByRole("button", { name: "Hide sidebar" }).click();
    // Hidden once its transition ends: shown again, it is still invisible for
    // the first frame of the next.
    await expect
      .poll(() =>
        page
          .locator("#shell-navigation")
          .evaluate((nav) => getComputedStyle(nav).visibility),
      )
      .toBe("hidden");
    await note(page).fill("draft");
    await page.keyboard.press("ControlOrMeta+d");
    await expect(bestieRow(page)).toBeFocused();
    await expect(keysShown(page)).toHaveCount(1);
    await expect(bestieRow(page)).toHaveAttribute("aria-keyshortcuts", "1");
    await page.keyboard.press("Escape");
    await expect(note(page)).toBeFocused();
    await expect(page.locator("#shell-navigation")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  test("switching community drops the numbers; the new list's keys are its own", async ({
    page,
  }) => {
    await page.goto(fixture);
    await note(page).click();
    await page.keyboard.press("ControlOrMeta+d");
    await expect(bestieRow(page)).toBeFocused();
    await expect(keysShown(page)).toHaveCount(1);
    await page.evaluate(() => window.bestieFixture.switchCommunity());
    await expect(keysShown(page)).toHaveCount(0);
    await expect(page.locator("[aria-keyshortcuts]")).toHaveCount(0);
    await page.getByRole("button", { name: /^Notes/ }).focus();
    await page.keyboard.press("1");
    expect(
      await page.evaluate(() => window.bestieFixture.target()),
    ).toMatchObject({ pluginId: "example.notes" });
    await note(page).click();
    await page.keyboard.type("2");
    await expect(note(page)).toHaveValue("2");
  });

  test("an embedded app with focus keeps the shortcut", async ({ page }) => {
    await page.goto(fixture);
    // An embedded app is another origin's document: its keys go to it, not
    // to Buzz's own window.
    await page.evaluate(() => {
      const app = document.createElement("iframe");
      app.title = "Embedded app";
      app.sandbox = "allow-scripts";
      app.srcdoc = `<input aria-label="App field"><script>
        addEventListener("keydown", (event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "d") {
            event.preventDefault();
            document.title = "app got the shortcut";
            document.querySelector("input").value += "[shortcut]";
          }
        });
      </script>`;
      document.querySelector("section[aria-label=Notes]").append(app);
    });
    const field = page
      .frameLocator('iframe[title="Embedded app"]')
      .getByRole("textbox", { name: "App field" });
    await field.click();
    await page.keyboard.press("ControlOrMeta+d");
    await expect(field).toHaveValue("[shortcut]");
    await expect(field).toBeFocused();
    await expect(keysShown(page)).toHaveCount(0);
    await expect(bestieRow(page)).not.toBeFocused();
    expect(
      await page.evaluate(() => window.bestieFixture.target()),
    ).toMatchObject({ pluginId: "example.notes" });
  });
});
