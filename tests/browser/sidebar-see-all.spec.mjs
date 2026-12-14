import { test, expect } from "./fixture.mjs";
import { open } from "./timeline.mjs";

test.use({
  productionBroker: true,
  savedSidebar: true,
  sortingSidebar: true,
  savedSidebarAssignments: { cedar: "work", maple: "work", willow: "work" },
});

test("See all expands a card in place and Show less restores its previous size", async ({
  page,
  app,
}) => {
  await open(page, app);
  const list = page.getByRole("navigation", { name: "Subscribed channels" });
  const resize = list.getByRole("separator", { name: "Resize Work" });
  const card = resize.locator("xpath=ancestor::*[@data-sidebar-section]");
  const otherCard = list.getByText("Direct messages", { exact: true });
  await expect(resize).toHaveAttribute("aria-valuenow", "4");
  await resize.press("ArrowUp");
  await expect(resize).toHaveAttribute("aria-valuenow", "3");

  const seeAll = card.getByRole("button", { name: /See all in Work/ });
  const hidden = card.locator("button[data-channel-id]").last();
  await expect(hidden).not.toBeInViewport();
  await seeAll.press("Enter");

  const showLess = card.getByRole("button", { name: "Show less in Work" });
  await expect(showLess).toHaveAttribute("aria-expanded", "true");
  await expect(hidden).toBeFocused();
  await expect(otherCard).toBeInViewport();

  await hidden.click();
  await expect(hidden).toHaveAttribute("aria-current", "page");
  await expect(showLess).toBeVisible();

  await showLess.click();
  await expect(seeAll).toHaveAttribute("aria-expanded", "false");
  await expect(seeAll).toBeFocused();
  await expect(resize).toHaveAttribute("aria-valuenow", "3");
  await expect(otherCard).toBeInViewport();
});
