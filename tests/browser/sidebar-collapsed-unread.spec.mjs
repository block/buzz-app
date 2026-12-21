import { finalizeEvent, generateSecretKey } from "nostr-tools";
import { test, expect } from "./fixture.mjs";
import { open } from "./timeline.mjs";
import { holdReadingFocus } from "./reading.mjs";

test.use({
  productionBroker: true,
  readState: true,
  savedSidebar: true,
  video: "on",
  pluginFixtures: true,
  historyCounts: { alpha: 2, beta: 2 },
});

// Follow the heading cue to unread conversations without opening every card.
test("collapsed headings follow unread, confirmed mute and read changes", async ({
  page,
  app,
}, info) => {
  // The broker signs against wall time. Put the later fixture arrival just
  // beyond the click cutoff while keeping publication time valid.
  const now = Math.floor(Date.now() / 1000);
  await page.clock.setFixedTime(new Date(now * 1000));
  await holdReadingFocus(page);
  await open(page, app);
  const section = page.locator('[data-sidebar-section="group:work"]');
  const summary = section.locator("summary");
  const cue = summary.getByRole("img", { name: "Unread conversations" });
  const beta = section.locator('button[data-channel-id="beta"]');
  const badge = beta.locator("[data-channel-unread]");
  const menu = page.getByRole("menu", { name: "Actions for Beta" });
  const action = async (name) => {
    await beta.click({ button: "right" });
    await menu.getByRole("menuitem", { name, exact: true }).click();
    await expect(menu).toBeHidden();
  };
  // A renamable heading's click waits out the double-click window before it
  // toggles, so wait for the rows before the next click.
  const disclose = async (open) => {
    await summary.click();
    if (open) await expect(beta).toBeVisible();
    else await expect(beta).toBeHidden();
  };
  await expect(badge).toHaveCount(1);
  await disclose(false);
  await expect(cue).toBeVisible();
  await expect(summary).toHaveAccessibleDescription("Unread conversations");
  await section.screenshot({
    path: info.outputPath("collapsed-workspace.png"),
  });
  await summary.press("Enter");
  await expect(beta).toBeVisible();
  await action("Mute");
  await expect(
    beta.getByRole("img", { name: "Muted", exact: true }),
  ).toBeVisible();
  await expect(badge).toHaveCount(0);
  await disclose(false);
  await expect(cue).toHaveCount(0);
  await disclose(true);
  await action("Unmute");
  await expect(
    beta.getByRole("img", { name: "Muted", exact: true }),
  ).toHaveCount(0);
  await expect(cue).toBeVisible();
  await action("Mark as read");
  await expect(badge).toHaveCount(0);
  await disclose(false);
  await expect(cue).toHaveCount(0);
  // New evidence must update the heading without reopening its hidden rows.
  await expect.poll(() => app.relay.hasRoute("primary", "beta")).toBe(true);
  app.append(
    "primary",
    "beta",
    "Unread while collapsed",
    true,
    false,
    undefined,
    undefined,
    [],
    now + 1,
  );
  await expect(cue).toBeVisible();
  await expect(beta).toBeHidden();
  // Multiple mentions in one conversation replace the dot with a single count.
  for (const text of [
    "First mention while collapsed",
    "Second mention while collapsed",
  ])
    app.append(
      "primary",
      "beta",
      text,
      true,
      false,
      undefined,
      undefined,
      [["p", app.viewer]],
      now + 1,
    );
  const count = summary.getByRole("img", { name: "1 conversation needs you" });
  await expect(count).toHaveText("1");
  await expect(summary).toHaveAccessibleDescription("1 conversation needs you");
  await expect(cue).toHaveCount(0);
  await section.screenshot({
    path: info.outputPath("collapsed-workspace-count.png"),
  });
  // The conversation keeps its unread when it moves to a built-in section.
  await summary.press("Enter");
  await beta.click({ button: "right" });
  const move = menu.getByRole("menuitem", { name: "Move to", exact: true });
  await move.focus();
  await move.press("ArrowRight");
  await page
    .getByRole("menu", { name: "Move Beta to workspace", exact: true })
    .getByRole("menuitem", { name: /^Remove from / })
    .click();
  const team = page.locator('[data-sidebar-section="channels"]');
  const unfiled = team.locator('button[data-channel-id="beta"]');
  await expect(unfiled).toBeVisible();
  await expect(beta).toHaveCount(0);
  await expect(cue).toHaveCount(0);
  const teamSummary = team.locator("summary");
  await teamSummary.click();
  await expect(unfiled).toBeHidden();
  await expect(
    teamSummary.getByRole("img", { name: "Unread conversations" }),
  ).toBeVisible();
  await teamSummary.press("Enter");
  await expect(unfiled).toBeVisible();
});

test.describe("thread activity", () => {
  test.use({
    threadUnread: true,
    historyCounts: { alpha: 20, beta: 1 },
  });

  test("unread replies highlight a collapsed starred heading after reading the timeline", async ({
    page,
    app,
  }) => {
    await holdReadingFocus(page);
    await open(page, app);
    const section = page.locator('[data-sidebar-section="starred"]');
    const alpha = section.locator('button[data-channel-id="alpha"]');
    // Move to Beta, then a later reply in a followed thread leaves Alpha
    // needing the viewer.
    await page.locator('button[data-channel-id="beta"]').first().click();
    // The viewer's own thread: a broadcast in a peer's thread is only bold.
    const root = app.histories
      .get("primary/alpha")
      .find((event) => event.content === "Thread root 0");
    app.relay.publish(
      "primary",
      finalizeEvent(
        {
          kind: 9,
          created_at: Math.floor(Date.now() / 1000),
          content: "Later broadcast reply",
          tags: [
            ["h", "alpha"],
            ["e", root.id, "", "reply"],
            ["broadcast", "1"],
          ],
        },
        generateSecretKey(),
      ),
    );
    await expect(alpha.locator("[data-channel-needs-you]")).toHaveCount(1);
    // The timeline's public read operation clears top-level backlog, preserving
    // replies until their own thread is read. This is real engine state.
    await page.evaluate(async () => {
      const session = window.fixtureRelay.snapshot().session;
      const messages = session.channels
        .window("alpha")
        .rows.filter(
          (row) => !row.membership && !row.huddle && !row.threadRootId,
        )
        .map((row) => row.id);
      await session.unread.markTimelineRead("alpha", messages);
    });
    await expect(alpha.locator("[data-channel-unread-title]")).toHaveCount(0);
    await expect(alpha.locator("[data-channel-needs-you]")).toHaveCount(1);
    const summary = section.locator("summary");
    const cue = summary.getByRole("img", { name: "Unread conversations" });
    await summary.click();
    await expect(cue).toBeVisible();
    await expect(alpha).toBeHidden();
    await summary.click();
    await alpha.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mute", exact: true }).click();
    await expect(
      alpha.getByRole("img", { name: "Muted", exact: true }),
    ).toBeVisible();
    await expect(alpha.locator("[data-channel-needs-you]")).toHaveCount(0);
    await expect(
      alpha.getByRole("img", { name: /observed unread messages/ }),
    ).toBeVisible();
    await summary.click();
    await expect(cue).toBeVisible();
  });

  test("a broadcast reply in a peer's thread bolds the row without a dot", async ({
    page,
    app,
  }) => {
    await holdReadingFocus(page);
    await open(page, app);
    const alpha = page
      .locator('[data-sidebar-section="starred"]')
      .locator('button[data-channel-id="alpha"]');
    await page.locator('button[data-channel-id="beta"]').first().click();
    const root = app.histories
      .get("primary/alpha")
      .find((event) => event.content === "Thread root 1");
    app.relay.publish(
      "primary",
      finalizeEvent(
        {
          kind: 9,
          created_at: Math.floor(Date.now() / 1000),
          content: "Broadcast in a peer's thread",
          tags: [
            ["h", "alpha"],
            ["e", root.id, "", "reply"],
            ["broadcast", "1"],
          ],
        },
        generateSecretKey(),
      ),
    );
    // Bold, like a new top-level post.
    await expect(
      alpha.locator("xpath=ancestor::*[@data-channel-sidebar-row]"),
    ).toHaveAttribute("data-ordinary", "true");
    await expect(alpha.locator("[data-channel-activity]")).toHaveCount(0);
    await expect(
      alpha.locator('[data-channel-unread][data-priority="true"]'),
    ).toHaveCount(0);
  });
});
