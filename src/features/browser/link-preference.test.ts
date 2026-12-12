// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  openLinksInBrowser,
  openLinksInBrowserSetting,
  setOpenLinksInBrowser,
} from "./link-preference";

afterEach(() => {
  vi.restoreAllMocks();
  setOpenLinksInBrowser(false);
  localStorage.clear();
});

it("defaults to Buzz panels and saves browser opening as a device setting", () => {
  const listener = vi.fn();
  const unsubscribe = openLinksInBrowserSetting.subscribe(listener);
  expect(openLinksInBrowser()).toBe(false);
  openLinksInBrowserSetting.write(true);
  expect(openLinksInBrowser()).toBe(true);
  expect(openLinksInBrowserSetting.read()).toEqual({
    value: true,
    unsaved: null,
  });
  expect(listener).toHaveBeenCalledTimes(1);
  unsubscribe();
});

it("keeps an unsaved choice active and follows another window's change", () => {
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
  setOpenLinksInBrowser(true);
  expect(openLinksInBrowser()).toBe(true);
  expect(openLinksInBrowserSetting.read().unsaved).toMatch(
    /could not be saved/,
  );
  write.mockRestore();
  const unsubscribe = openLinksInBrowserSetting.subscribe(() => {});
  localStorage.setItem("buzz.links.open-in-browser.v1", "off");
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "buzz.links.open-in-browser.v1",
      storageArea: localStorage,
    }),
  );
  expect(openLinksInBrowser()).toBe(false);
  unsubscribe();
});
