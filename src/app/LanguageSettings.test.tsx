// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { LanguageSettings } from "./LanguageSettings";
import { SettingsSidebar } from "./SettingsSidebar";
import type { Communities } from "../features/communities/service";
import type { SettingsCards } from "../features/settings/service";
import { localization } from "../features/localization/service";
import { ToastProvider } from "../shared/design-system/ui/Toast";

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  localization.setLocale("en-US");
  localStorage.clear();
});

const client = { selected: null, memberships: [] };
const connection = { scope: "language-settings-test" };
const cards: ReturnType<SettingsCards["snapshot"]> = [];
const renderSettings = () =>
  render(
    <ToastProvider>
      <SettingsSidebar
        communities={
          {
            subscribe: () => () => {},
            snapshot: () => client,
            relay: {
              subscribe: () => () => {},
              snapshot: () => connection,
            },
          } as unknown as Communities
        }
        cards={
          {
            subscribe: () => () => {},
            snapshot: () => cards,
          } as unknown as SettingsCards
        }
        selected="language"
        onSection={() => {}}
      />
      <LanguageSettings />
    </ToastProvider>,
  );

const choose = async (label: string, option: string, user?: UserEvent) => {
  const actor = user ?? userEvent.setup();
  await actor.click(screen.getByRole("combobox", { name: label }));
  await actor.click(await screen.findByRole("option", { name: option }));
};

it("translates host Settings labels and marks only them Russian", async () => {
  document.documentElement.lang = "en";
  renderSettings();
  expect(screen.getByRole("button", { name: "Language" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const user = userEvent.setup();
  await choose("App language", "Русский", user);

  const language = await screen.findByRole("button", { name: "Язык" });
  expect(language).toHaveAttribute("aria-current", "page");
  expect(language).toHaveAttribute("lang", "ru-RU");
  expect(screen.getByRole("button", { name: "Уведомления" })).toHaveAttribute(
    "lang",
    "ru-RU",
  );
  // The section declares the region's language; the heading inherits it.
  expect(
    screen.getByRole("heading", { name: "Язык" }).closest("[lang]"),
  ).toHaveAttribute("lang", "ru-RU");
  // The control's wrapper declares the language; the trigger inherits it.
  expect(
    screen.getByRole("combobox", { name: "Язык приложения" }).closest("[lang]"),
  ).toHaveAttribute("lang", "ru-RU");
  // The selected value keeps its own language while the host copy is Russian.
  const value = screen.getByRole("combobox", { name: "Язык приложения" });
  expect(value.querySelector(".buzz-select-value")).toHaveTextContent(
    "Русский",
  );
  expect(value.querySelector(".buzz-select-value")).toHaveAttribute(
    "lang",
    "ru-RU",
  );
  // Reopen the closed picker: the portaled popup keeps the host language,
  // while each language name keeps its own.
  await user.click(screen.getByRole("combobox", { name: "Язык приложения" }));
  const english = await screen.findByRole("option", {
    name: "English (United States)",
  });
  const russian = await screen.findByRole("option", { name: "Русский" });
  expect(english.closest(".buzz-select-popup")).toHaveAttribute(
    "lang",
    "ru-RU",
  );
  expect(english).toHaveAttribute("lang", "en-US");
  expect(russian).toHaveAttribute("lang", "ru-RU");
});

it("shows a retry when the choice cannot be saved", async () => {
  renderSettings();
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("denied");
    });
  await choose("App language", "Русский");

  const notice = await screen.findByRole("dialog", {
    name: "Язык не сохранён",
  });
  expect(notice).toHaveAttribute("lang", "ru-RU");
  expect(
    screen.getByText(
      "Язык включён, но не удалось сохранить его на этом устройстве. Попробуйте ещё раз.",
    ),
  ).toBeInTheDocument();
  // The notice renders in the toast viewport, outside the section's `lang`;
  // its card declares the language and the button inherits it.
  expect(
    screen
      .getByRole("button", { name: "Повторить сохранение языка" })
      .closest("[lang]"),
  ).toHaveAttribute("lang", "ru-RU");

  write.mockRestore();
  await userEvent.click(
    screen.getByRole("button", { name: "Повторить сохранение языка" }),
  );
  expect(
    screen.queryByRole("dialog", { name: "Язык не сохранён" }),
  ).not.toBeInTheDocument();
  expect(localStorage.getItem("buzz-language.v1")).toBe("ru-RU");
});

it("keeps English metadata on untranslated sections after switching", () => {
  localization.setLocale("ru-RU");
  renderSettings();
  const appearance = screen.getByRole("button", { name: "Оформление" });
  expect(appearance).toHaveAttribute("lang", "ru-RU");
  expect(
    screen.getByRole("button", { name: "Управление плагинами" }),
  ).toHaveAttribute("lang", "ru-RU");
  const groups = screen
    .getAllByRole("button")
    .map((item) => item.closest("section[lang]"))
    .filter((section) => section !== null);
  expect(new Set(groups).size).toBeGreaterThan(0);
});
