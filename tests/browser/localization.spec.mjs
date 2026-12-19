// Browser-only boundaries: the real navigator locale at startup, persistence
// across reload, and inherited language metadata in the composed app.
import { selectSettingsSection, settingsSections } from "./navigation.mjs";
import { test, expect } from "./fixture.mjs";

test.use({ locale: "ru-RU" });

const lang = (locator) =>
  locator.evaluate((node) => node.closest("[lang]")?.getAttribute("lang"));
const ruNames = { profile: "Ваш профиль", settings: "Настройки" };
const enNames = { profile: "Your profile", settings: "Settings" };
const openSettings = async (page, names) => {
  await page.getByRole("button", { name: names.profile, exact: true }).click();
  await page
    .getByRole("menuitem", { name: names.settings, exact: true })
    .click();
};
const closeSettings = async (page, label) => {
  await page.getByRole("button", { name: label, exact: true }).click();
};

test("Language starts from the browser locale, marks translated copy, and saves a choice", async ({
  page,
  app,
}) => {
  await page.goto(app.origin);
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  // The composer's chrome is translated; the field itself holds user text, so
  // it keeps the document's English metadata.
  const composer = page.getByRole("textbox", {
    name: "Сообщение в #Alpha",
  });
  await expect(composer).toBeVisible();
  expect(await lang(composer)).toBe("en");
  expect(
    await lang(page.locator('[data-placeholder="Сообщение в #Alpha"]')),
  ).toBe("ru-RU");
  expect(
    await lang(page.getByRole("button", { name: "Отправить сообщение" })),
  ).toBe("ru-RU");

  await openSettings(page, ruNames);
  await expect(
    page.getByRole("heading", { name: "Настройки", level: 1 }),
  ).toHaveCount(1);
  // Switching the app language never rewrites the document's own metadata.
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  await selectSettingsSection(page, "Уведомления");
  const notifications = page.getByRole("region", {
    name: "Уведомления",
    exact: true,
  });
  expect(await lang(notifications)).toBe("ru-RU");

  await selectSettingsSection(page, "Язык");
  const picker = page.getByRole("combobox", { name: "Язык приложения" });
  expect(await lang(picker)).toBe("ru-RU");
  await picker.click();
  const popup = page.getByRole("listbox");
  expect(await lang(popup.getByText("Язык приложения", { exact: true }))).toBe(
    "ru-RU",
  );
  const english = popup.getByRole("option", {
    name: "English (United States)",
    exact: true,
  });
  expect(await lang(english)).toBe("en-US");
  expect(
    await lang(popup.getByRole("option", { name: "Русский", exact: true })),
  ).toBe("ru-RU");
  await english.click();
  expect(
    await lang(
      page
        .getByRole("combobox", { name: "App language" })
        .getByText("English (United States)", { exact: true }),
    ),
  ).toBe("en-US");
  await expect(
    page.getByRole("region", { name: "Language", exact: true }),
  ).toBeVisible();

  // The saved choice outranks the browser's Russian preference.
  await closeSettings(page, "Close Settings");
  await page.reload();
  await openSettings(page, enNames);
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toHaveCount(1);
});

// Real Settings navigation and the host toast portal exercise lifecycle/focus
// boundaries that service tests and an isolated component cannot establish.
test("unsaved language recovery survives leaving Settings", async ({
  page,
  app,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("buzz-language.v1", "en-US"),
  );
  await page.goto(app.origin);
  await openSettings(page, enNames);
  await selectSettingsSection(page, "Language");
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.restoreStorage = () => {
      Storage.prototype.setItem = original;
    };
    Storage.prototype.setItem = function (key, value) {
      if (key === "buzz-language.v1")
        throw new DOMException("denied", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  await page.getByRole("combobox", { name: "App language" }).click();
  await page.getByRole("option", { name: "Русский", exact: true }).click();
  const notice = page.getByRole("dialog", {
    name: "Язык не сохранён",
    exact: true,
  });
  await expect(notice).toBeVisible();
  expect(await lang(notice)).toBe("ru-RU");
  // Leaving Settings unmounts the notice's section without losing its state.
  await closeSettings(page, "Закрыть настройки");
  await expect(notice).toHaveCount(0);
  await openSettings(page, ruNames);
  await selectSettingsSection(page, "Язык");
  await expect(notice).toBeVisible();
  await page.evaluate(() => window.restoreStorage());
  await notice
    .getByRole("button", { name: "Повторить сохранение языка" })
    .click();
  await expect(notice).toHaveCount(0);
  expect(
    await page.evaluate(() => localStorage.getItem("buzz-language.v1")),
  ).toBe("ru-RU");
});

// The settings navigation's tab order picks up the new section.
test("Language follows Appearance in the settings navigation", async ({
  page,
  app,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("buzz-language.v1", "ru-RU"),
  );
  await page.goto(app.origin);
  await openSettings(page, ruNames);
  const sections = settingsSections(page);
  await sections
    .getByRole("button", { name: "Оформление", exact: true })
    .focus();
  await page.keyboard.press("Tab");
  await expect(
    sections.getByRole("button", { name: "Язык", exact: true }),
  ).toBeFocused();
});
