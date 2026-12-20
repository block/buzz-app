// @vitest-environment jsdom
import { msg } from "@lingui/core/macro";
import { afterEach, expect, it, vi } from "vitest";
import { createLocalization, LANGUAGE_KEY } from "./service";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const host = (languages: readonly string[], storage: Storage = localStorage) =>
  ({
    navigator: { languages },
    localStorage: storage,
    addEventListener: window.addEventListener.bind(window),
  }) as unknown as Window;

it("starts in the first supported system language", () => {
  const { i18n } = createLocalization(host(["fr-FR", "ru-RU"]));
  expect(i18n.locale).toBe("ru-RU");
  expect(i18n._(msg`Settings`)).toBe("Настройки");
});

it("starts in the saved language over the system language", () => {
  localStorage.setItem(LANGUAGE_KEY, "en-US");
  expect(createLocalization(host(["ru-RU"])).i18n.locale).toBe("en-US");
});

it("saves a choice and follows changes made in another window", () => {
  const localization = createLocalization(host(["en-US"]));
  expect(localization.setLocale("ru-RU")).toBe(true);
  expect(localStorage.getItem(LANGUAGE_KEY)).toBe("ru-RU");

  localStorage.setItem(LANGUAGE_KEY, "en-US");
  window.dispatchEvent(new StorageEvent("storage", { key: LANGUAGE_KEY }));
  expect(localization.i18n.locale).toBe("en-US");
});

it("keeps the document's language metadata while switching", () => {
  document.documentElement.lang = "en";
  createLocalization(host(["en-US"])).setLocale("ru-RU");
  expect(document.documentElement.lang).toBe("en");
});

it("applies an unsaved choice for this session when storage fails", () => {
  const failing = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
  } as unknown as Storage;
  const localization = createLocalization(host(["en-US"], failing));
  expect(localization.i18n.locale).toBe("en-US");
  expect(localization.setLocale("ru-RU")).toBe(false);
  expect(localization.i18n.locale).toBe("ru-RU");
});

it("notifies Lingui subscribers when the locale changes", () => {
  const { i18n, setLocale } = createLocalization(host(["en-US"]));
  const observed: string[] = [];
  i18n.on("change", () => observed.push(i18n.locale));
  setLocale("ru-RU");
  expect(observed).toContain("ru-RU");
  expect(i18n._(msg`Settings`)).toBe("Настройки");
});

it("rejects a locale that is not registered", () => {
  const localization = createLocalization(host(["en-US"]));
  expect(() => localization.setLocale("fr-FR")).toThrow("Unsupported locale");
  expect(localStorage.getItem(LANGUAGE_KEY)).toBeNull();
});

it("publishes unsaved status across subscribers until a successful retry", () => {
  const localization = createLocalization(host(["en-US"]));
  // Subscribers record the status they observe on each notification, so an
  // extra harmless notification cannot change what they observe.
  const firstSeen: boolean[] = [];
  const reopenedSeen: boolean[] = [];
  const unsubscribe = localization.subscribe(() =>
    firstSeen.push(localization.unsaved()),
  );
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("denied");
    });
  expect(localization.unsaved()).toBe(false);
  localization.setLocale("ru-RU");
  expect(localization.unsaved()).toBe(true);
  // The attached subscriber was told the choice did not save.
  expect(firstSeen).toContain(true);
  unsubscribe();
  localization.subscribe(() => reopenedSeen.push(localization.unsaved()));
  localization.setLocale("ru-RU");
  expect(localization.unsaved()).toBe(true);

  write.mockRestore();
  expect(localization.setLocale("ru-RU")).toBe(true);
  expect(localization.unsaved()).toBe(false);
  // The successful retry is observed by the subscriber still attached, and
  // the unsubscribed one keeps only what it observed before leaving.
  expect(reopenedSeen).toContain(false);
  expect(firstSeen).not.toContain(false);
});

it("clears unsaved status only after reconciling readable local storage", () => {
  const localization = createLocalization(host(["en-US"]));
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("denied");
    });
  localization.setLocale("ru-RU");
  write.mockRestore();
  localStorage.setItem(LANGUAGE_KEY, "en-US");

  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("denied");
  });
  window.dispatchEvent(new StorageEvent("storage", { key: LANGUAGE_KEY }));
  expect(localization.i18n.locale).toBe("ru-RU");
  expect(localization.unsaved()).toBe(true);
  read.mockRestore();

  window.dispatchEvent(new StorageEvent("storage", { key: "unrelated" }));
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: LANGUAGE_KEY,
      storageArea: sessionStorage,
    }),
  );
  expect(localization.i18n.locale).toBe("ru-RU");
  expect(localization.unsaved()).toBe(true);

  // The current stored choice wins over stale event data.
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: LANGUAGE_KEY,
      newValue: "ru-RU",
      storageArea: localStorage,
    }),
  );
  expect(localization.i18n.locale).toBe("en-US");
  expect(localization.unsaved()).toBe(false);
});
