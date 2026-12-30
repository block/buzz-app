import { test, expect } from "./fixture.mjs";
import { open, settle } from "./timeline.mjs";

// Browser-only: which tab and sheet are on screen as visits, panes and the
// inline thread change together.
test.use({
  productionBroker: true,
  readState: true,
  threadUnread: true,
  historyCounts: { alpha: 20, beta: 1 },
  localAgentActivity: true,
  threadPlacement: "inline",
});

const agent =
  "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const main = (page) => page.locator("[data-main-workspace]");
const side = (page) => page.locator("[data-panel-workspace]");
const thread = (page) =>
  page
    .locator("[data-details-sheet-surface]")
    .and(page.getByRole("dialog", { name: "Thread", exact: true }));
const draft = (page) =>
  thread(page).getByRole("textbox", { name: "Reply to thread", exact: true });
const transcript = (scope) =>
  scope.getByRole("tab", { name: "Local tester", exact: true });
const selected = (scope) =>
  scope.getByRole("tab", { name: "Local tester", exact: true, selected: true });
const conversationTab = (page) => main(page).getByRole("tab").first();
const openTranscript = (page) =>
  thread(page)
    .getByRole("button", { name: /^View agent activity: Local tester/ })
    .press("Enter");

const openThread = (page, root) =>
  page
    .locator(`[data-channel-timeline] [data-message-id="${root.id}"]`)
    .getByRole("button", { name: /^View thread:/ })
    .click();
const closeThread = (page) =>
  thread(page).getByRole("button", { name: "Close", exact: true }).click();

/** A half-written reply in an inline thread the agent is at work in. */
test.beforeEach(async ({ page, app }) => {
  await open(page, app);
  await page.waitForFunction(
    (key) => !!window.localAgentFixture?.services().agents.find(key),
    agent,
  );
  await settle(page);
  const root = app.histories
    .get("primary/alpha")
    .findLast((row) => row.content.startsWith("Thread root"));
  await openThread(page, root);
  await expect(draft(page)).toBeFocused();
  app.relay.publish(
    "primary",
    app.sign({
      kind: 9,
      content: "Please look into this",
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ["h", "alpha"],
        ["e", root.id, "", "root"],
        ["e", root.id, "", "reply"],
        ["p", agent],
      ],
    }),
  );
  await expect
    .poll(() => page.evaluate(() => window.localAgentFixture.pending().length))
    .toBe(1);
  await page.evaluate(() =>
    window.localAgentFixture.handover(window.localAgentFixture.pending()[0]),
  );
  await draft(page).fill("half a thought");
});

test("a transcript opened from a thread stays open until it is closed", async ({
  page,
}) => {
  await openTranscript(page);
  await expect(selected(main(page))).toBeVisible();

  // The conversation's own tab shows the thread as it was left.
  await conversationTab(page).click();
  await expect(draft(page)).toHaveText("half a thought");
  await expect(transcript(main(page))).toHaveCount(1);

  // Asking again selects the open tab, and Back leaves it.
  await openTranscript(page);
  await expect(selected(main(page))).toHaveCount(1);
  await page.goBack();
  await expect(draft(page)).toHaveText("half a thought");
  await expect(transcript(main(page))).toHaveCount(1);
  await page.goForward();
  await expect(selected(main(page))).toBeVisible();

  await page.locator('[data-channel-id="beta"]').click();
  await expect(transcript(page)).toHaveCount(0);
  await page.goBack();
  await expect(selected(main(page))).toBeVisible();

  await main(page)
    .getByRole("button", { name: "Close Local tester tab", exact: true })
    .click();
  await expect(draft(page)).toHaveText("half a thought");
  await expect(transcript(page)).toHaveCount(0);
});

test("a transcript moves beside its thread, and opens over it again once that pane is hidden", async ({
  page,
  app,
}) => {
  await openTranscript(page);
  await main(page)
    .getByRole("button", { name: "Move to side panel", exact: true })
    .click();
  await expect(selected(side(page))).toBeFocused();
  await expect(draft(page)).toHaveText("half a thought");

  // On screen there, asking again leaves it there.
  await openTranscript(page);
  await expect(selected(side(page))).toBeVisible();
  await expect(transcript(page)).toHaveCount(1);

  // Closing the thread leaves it there too.
  await closeThread(page);
  await expect(thread(page)).toHaveCount(0);
  await expect(selected(side(page))).toBeVisible();
  await page.goBack();
  await expect(side(page)).toBeHidden();

  // Another thread leaves that pane hidden.
  const roots = app.histories
    .get("primary/alpha")
    .filter((row) => row.content.startsWith("Thread root"));
  await openThread(page, roots.at(-2));
  await expect(draft(page)).toHaveText("");
  await expect(side(page)).toBeHidden();
  await closeThread(page);
  await openThread(page, roots.at(-1));
  await expect(draft(page)).toBeFocused();

  await openTranscript(page);
  await expect(selected(main(page))).toBeVisible();
  await expect(side(page)).toBeHidden();

  // Closing the thread leaves the transcript open.
  await conversationTab(page).click();
  await closeThread(page);
  await expect(thread(page)).toHaveCount(0);
  await expect(transcript(main(page))).toHaveCount(1);
});
