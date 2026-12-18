import { test, expect } from "./source-fixture.mjs";
import { hoverRow, virtuaIdle } from "./timeline.mjs";

test.use({ video: "on", viewport: { width: 740, height: 520 } });

test("a viewer can act on an expanded card and reopen minimized cards from either presentation", async ({
  page,
}) => {
  await page.goto(
    "/tests/fixtures/activity-groups.html?thread-title&gutter&cards",
  );
  const history = page.getByRole("region", { name: "Channel message history" });
  const button = (name) => page.getByRole("button", { name });
  const mark = button(/Forecast: Clear skies/);
  const invite = button(/Invitation: Saturday picnic/);
  await expect(mark).toBeVisible();
  await expect(invite).toHaveCount(0);
  await button("Accept invitation").click();
  await expect(invite).toBeVisible();
  await virtuaIdle(page, history);
  await hoverRow(page, mark, history);
  await button(/Show message: .*Clear skies/).click();
  const line = button(/Forecast by .*Clear skies/);
  await expect(line).toBeFocused();
  await expect(page.getByText(/Sunny from/)).toBeVisible();
  await line.press("Escape");
  await expect(line).toHaveCount(0);
  await button("Compact rows").click();
  await expect(mark).toHaveCount(0);
  await expect(line).toBeVisible();
  const invitation = button(/Invitation by .*Saturday picnic/);
  await invitation.click();
  await expect(page.getByText(/Meet by the boathouse/)).toBeVisible();
  await invitation.click();
  await expect(page.getByText(/Meet by the boathouse/)).toBeHidden();
});
