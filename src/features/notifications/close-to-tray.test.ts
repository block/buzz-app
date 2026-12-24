// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { bindCloseToTray, closeToTrayPreference } from "./close-to-tray";

afterEach(() => localStorage.clear());

it("tells the host the saved choice at once and again on each change", () => {
  closeToTrayPreference.set(false);
  const apply = vi.fn(async () => {});
  const unbind = bindCloseToTray(apply);
  expect(apply.mock.calls).toEqual([[false]]);
  closeToTrayPreference.set(true);
  expect(apply.mock.calls).toEqual([[false], [true]]);
  unbind();
  closeToTrayPreference.set(false);
  expect(apply).toHaveBeenCalledTimes(2);
});
