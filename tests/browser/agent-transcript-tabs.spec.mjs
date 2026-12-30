import { test, expect } from "./fixture.mjs";
import { open, settle } from "./timeline.mjs";

// Browser-only: which tab and sheet are on screen as visits, panes and the
// inline thread change together. The address and tab store have unit tests.
test.use({
  productionBroker: true,
  readState: true,
  threadUnread: true,
  historyCounts: { alpha: 20, beta: 1 },
  localAgentActivity: true,
});

const agent =
  "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const main = (page) => page.locator("[data-main-workspace]");
const side = (page) => page.locator("[data-panel-workspace]");
const thread = (page) =>
  page
    .locator("[data-details-sheet-surface]")
    .and(page.getByRole("dialog", { name: "Thread", exact: true }));
const reply = (scope) =>
  scope.getByRole("textbox", { name: "Reply to thread", exact: true });
const transcript = (scope, key) =>
  scope.getByText(`Transcript of ${key}`, { exact: true });

/** The agent's sessions, which this page's fixture keeps. */
async function saveSessions(page, root) {
  await page.waitForFunction(() => !!window.localAgentFixture);
  await page.evaluate(
    (root) =>
      window.localAgentFixture.transcripts.sessions([
        { key: "threaded", channelId: "alpha", root, at: 2 },
        { key: "channel", channelId: "alpha", at: 1 },
      ]),
    root.id,
  );
}
async function openThread(page, root) {
  await page
    .locator(`[data-channel-timeline] [data-message-id="${root.id}"]`)
    .getByRole("button", { name: /^View thread:/ })
    .click();
  await expect(reply(thread(page))).toBeFocused();
}
/** Opens `root`'s thread inline with the agent at work in it. */
async function workingThread(page, app) {
  await open(page, app);
  await page.waitForFunction(
    (key) => !!window.localAgentFixture?.services().agents.find(key),
    agent,
  );
  await settle(page);
  const root = app.histories
    .get("primary/alpha")
    .findLast((row) => row.content.startsWith("Thread root"));
  await saveSessions(page, root);
  await openThread(page, root);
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
  return root;
}
const openTranscript = (page) =>
  thread(page)
    .getByRole("button", { name: /^View agent activity: Local tester/ })
    .press("Enter");

const tabs = (scope) => scope.getByRole("tab");
const transcriptTab = (scope, name = /^Local tester · Alpha · thread/) =>
  scope.getByRole("tab", { name });
const profile = (page) => page.getByRole("dialog", { name: /Profile/ });
const transcriptRows = (scope) =>
  scope.getByRole("button", { name: /^View transcript/ });
/** Goes Back until the side pane is hidden, its tabs kept. */
async function backToThread(page) {
  await expect(async () => {
    if (await side(page).isVisible()) await page.goBack();
    await expect(side(page)).toBeHidden({ timeout: 500 });
  }).toPass();
  await expect(reply(thread(page))).toHaveText("half a thought");
}
const closeThread = async (page) => {
  await thread(page)
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await expect(thread(page)).toHaveCount(0);
};
const toSide = (page) =>
  main(page).getByRole("button", { name: "Move to side panel", exact: true });

test.describe("Inline", () => {
  test.use({ threadPlacement: "inline" });

  test("a transcript opened from a thread stays open until it is closed", async ({
    page,
    app,
  }) => {
    await workingThread(page, app);
    await reply(thread(page)).fill("half a thought");
    await openTranscript(page);
    await expect(transcript(main(page), "threaded")).toBeVisible();
    await expect(tabs(main(page))).toHaveCount(2);
    await expect(profile(page)).toHaveCount(0);

    // The conversation's own tab shows the thread as it was left.
    await tabs(main(page)).first().click();
    await expect(transcript(page, "threaded")).toBeHidden();
    await expect(reply(thread(page))).toHaveText("half a thought");
    await expect(transcriptTab(main(page))).toHaveCount(1);

    // Asking again selects the open tab.
    await openTranscript(page);
    await expect(transcript(main(page), "threaded")).toBeVisible();
    await expect(tabs(main(page))).toHaveCount(2);

    // Back leaves it for the thread, then the thread for the channel.
    await page.goBack();
    await expect(reply(thread(page))).toBeVisible();
    await page.goBack();
    await expect(thread(page)).toHaveCount(0);
    await expect(transcriptTab(main(page))).toHaveCount(1);
    await page.goForward();
    await expect(reply(thread(page))).toHaveText("half a thought");
    await page.goForward();
    await expect(transcript(main(page), "threaded")).toBeVisible();

    await page.locator('[data-channel-id="beta"]').click();
    await expect(transcriptTab(page)).toHaveCount(0);
    await page.goBack();
    await expect(transcript(main(page), "threaded")).toBeVisible();

    await main(page)
      .getByRole("button", { name: /^Close Local tester · Alpha/ })
      .click();
    await expect(reply(thread(page))).toHaveText("half a thought");
    await expect(transcriptTab(page)).toHaveCount(0);
    await page.goBack();
    await expect(thread(page)).toHaveCount(0);
    await expect(transcriptTab(page)).toHaveCount(0);
  });

  test("a transcript moves beside the thread it was opened from", async ({
    page,
    app,
  }) => {
    await workingThread(page, app);
    await reply(thread(page)).fill("half a thought");
    await openTranscript(page);
    await expect(transcript(main(page), "threaded")).toBeVisible();
    await toSide(page).click();
    await expect(transcript(side(page), "threaded")).toBeVisible();
    await expect(reply(thread(page))).toBeVisible();
    await expect(reply(thread(page))).toHaveText("half a thought");
    await expect(transcriptTab(side(page))).toBeFocused();

    // Closing the thread leaves the transcript beside its channel.
    await closeThread(page);
    await expect(transcript(side(page), "threaded")).toBeVisible();
  });

  test("a reload keeps the transcript on screen", async ({ page, app }) => {
    const root = await workingThread(page, app);
    const reload = async () => {
      await page.reload();
      await saveSessions(page, root);
      await expect(transcript(main(page), "threaded")).toBeVisible();
      await expect(thread(page)).toHaveCount(0);
    };
    // Its tab chosen again, after its thread closed.
    await openTranscript(page);
    await expect(transcript(main(page), "threaded")).toBeVisible();
    await tabs(main(page)).first().click();
    await closeThread(page);
    await transcriptTab(main(page)).click();
    await expect(transcript(main(page), "threaded")).toBeVisible();
    await reload();
    // Left beside the channel by a thread that closed.
    await tabs(main(page)).first().click();
    await openThread(page, root);
    await transcriptTab(main(page)).click();
    await toSide(page).click();
    await closeThread(page);
    await expect(transcript(side(page), "threaded")).toBeVisible();
    await reload();
  });

  test("a tab left in a hidden side pane does not move a transcript there", async ({
    page,
    app,
  }) => {
    const root = await workingThread(page, app);
    await reply(thread(page)).fill("half a thought");

    // The agent's own profile, kept as a side tab that Back hides.
    await thread(page)
      .getByRole("button", { name: "View Local tester profile", exact: true })
      .click();
    await profile(page)
      .getByRole("button", { name: "Move to side panel", exact: true })
      .click();
    await side(page).getByRole("tab", { name: "Activity" }).click();
    await expect(transcriptRows(side(page))).not.toHaveCount(0);
    await backToThread(page);
    await openTranscript(page);
    await expect(transcript(main(page), "threaded")).toBeVisible();
    await expect(side(page)).toBeHidden();

    // The same transcript, moved to the side and hidden the same way.
    await toSide(page).click();
    await expect(transcript(side(page), "threaded")).toBeVisible();
    await expect(reply(thread(page))).toHaveText("half a thought");

    // On screen there, it is selected there.
    await openTranscript(page);
    await expect(transcriptTab(side(page))).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(transcriptTab(page)).toHaveCount(1);
    await expect(reply(thread(page))).toHaveText("half a thought");

    // Hidden, it stays so as another thread opens.
    await backToThread(page);
    await closeThread(page);
    const other = app.histories
      .get("primary/alpha")
      .findLast(
        (row) => row.content.startsWith("Thread root") && row.id !== root.id,
      );
    await openThread(page, other);
    await expect(side(page)).toBeHidden();
    await closeThread(page);
    await openThread(page, root);

    await openTranscript(page);
    await expect(transcript(main(page), "threaded")).toBeVisible();
    await expect(side(page)).toBeHidden();
    await tabs(main(page)).first().click();
    await expect(reply(thread(page))).toHaveText("half a thought");
  });

  test("another transcript opens in its own tab, and none outlasts access to its conversation", async ({
    page,
    app,
  }) => {
    await workingThread(page, app);
    await openTranscript(page);
    await expect(transcript(main(page), "threaded")).toBeVisible();
    await tabs(main(page)).first().click();
    await thread(page)
      .getByRole("button", { name: "View Local tester profile", exact: true })
      .click();
    await profile(page).getByRole("tab", { name: "Activity" }).click();
    await transcriptRows(profile(page)).last().click();
    await expect(transcript(main(page), "channel")).toBeVisible();
    await expect(profile(page)).toHaveCount(0);
    await expect(transcriptTab(page)).toHaveCount(1);

    app.relay.publish(
      "primary",
      app.signRelay({
        kind: 39002,
        content: "",
        created_at: Math.floor(Date.now() / 1000) + 5,
        tags: [["d", "alpha"]],
      }),
      { requireSubscriber: false },
    );
    await expect(page.getByText(/^Transcript of /)).toHaveCount(0);
  });
});
