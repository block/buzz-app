import { afterEach, expect, it, vi } from "vitest";
import { freezeArray, isStableArray } from "./freeze-array";

afterEach(() => vi.unstubAllEnvs());

it("freezes in tests so a mutation of a shared array fails", () => {
  const items = freezeArray([1, 2]);
  expect(() => (items as number[]).push(3)).toThrow(TypeError);
  expect(isStableArray(items)).toBe(true);
});

it("leaves the array unfrozen in production builds but still stable", () => {
  vi.stubEnv("DEV", false);
  const items = [1, 2];
  expect(freezeArray(items)).toBe(items);
  expect(Object.isFrozen(items)).toBe(false);
  expect(isStableArray(items)).toBe(true);
  expect(isStableArray([1, 2])).toBe(false);
});
