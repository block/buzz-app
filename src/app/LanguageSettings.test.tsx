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

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  localization.setLocale("en-US");
  localStorage.clear();
});

const client = { selected: null, memberships: [] };
const connection = { scope: "language-settings-test" };
const renderSettings = (cards: ReturnType<SettingsCards["snapshot"]> = []) =>
  render(
    <>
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
    </>,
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

  const notice = await screen.findByRole("alert");
  expect(notice).toHaveTextContent("Язык не сохранён");
  expect(notice.closest("[lang]")).toHaveAttribute("lang", "ru-RU");
  const retry = screen.getByRole("button", {
    name: "Повторить сохранение языка",
  });
  expect(retry.closest("[lang]")).toHaveAttribute("lang", "ru-RU");

  write.mockRestore();
  await userEvent.click(retry);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(retry).not.toBeInTheDocument();
  expect(localStorage.getItem("buzz-language.v1")).toBe("ru-RU");
});

it("keeps plugin titles and group names in English when Settings switches to Russian", async () => {
  renderSettings([
    {
      id: "templates",
      key: "buzz.channels/templates",
      pluginId: "buzz.channels",
      revision: "one",
      title: "Saved templates",
      group: "App",
      component: () => null,
    },
    {
      id: "hosted",
      key: "example/hosted",
      pluginId: "example",
      revision: "one",
      title: "Hosted communities",
      group: "Communities",
      component: () => null,
    },
  ]);
  await choose("App language", "Русский");
  const heading = (name: string) =>
    screen.getByRole("heading", { name }).closest("[lang]");
  expect(heading("Плагины")).toHaveAttribute("lang", "ru-RU");
  expect(heading("Communities")).toHaveAttribute("lang", "en-US");
  for (const name of ["Saved templates", "Hosted communities"]) {
    const row = screen.getByRole("button", { name });
    expect(row.closest("[lang]")).toHaveAttribute("lang", "en-US");
  }
});
