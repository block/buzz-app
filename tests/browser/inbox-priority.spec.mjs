import { test, expect } from "./fixture.mjs";
import { open } from "./timeline.mjs";

test.use({
  video: "on",
  productionBroker: true,
  readState: true,
  threadUnread: true,
  threadUnreadMentions: true,
  inboxDm: true,
  historyCounts: { alpha: 2, beta: 1 },
});

test("shows unread mentions and DMs and opens each filtered Activity view", async ({
  page,
  app,
}, testInfo) => {
  await open(page, app);
  const priority = page.getByRole("navigation", {
    name: "Priority activity",
  });
  const mentions = priority.getByRole("button", { name: /^Mentions/ });
  const dms = priority.getByRole("button", { name: /^DMs/ });
  await expect(
    mentions.getByRole("img", { name: "2 unread mentions" }),
  ).toBeVisible();
  await expect(dms.getByRole("img", { name: "1 unread DM" })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("priority-sidebar.png"),
  });

  await mentions.press("Enter");
  const inbox = page.getByRole("region", { name: "Activity", exact: true });
  const tabs = inbox.getByRole("tablist", { name: "Activity type" });
  const unread = inbox.getByRole("switch", { name: "Unread", exact: true });
  const rows = inbox
    .getByRole("list", { name: "Activity", exact: true })
    .getByRole("listitem");
  await expect(tabs.getByRole("tab", { name: "Mentions" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(unread).toBeChecked();
  await expect(rows).toHaveCount(2);
  const mention = rows.filter({ hasText: "Unread reply 1" });
  await mention.hover();
  await mention.getByRole("button", { name: /^Mark as read / }).click();
  await expect(
    mentions.getByRole("img", { name: "1 unread mention" }),
  ).toBeVisible();

  await dms.click();
  await expect(tabs.getByRole("tab", { name: "DMs" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(unread).toBeChecked();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Inbox DM fixture reply");
  await rows.first().hover();
  await rows
    .first()
    .getByRole("button", { name: /^Mark as read / })
    .click();
  await expect(dms.getByRole("img")).toHaveCount(0);
  await expect(
    mentions.getByRole("img", { name: "1 unread mention" }),
  ).toBeVisible();
});
