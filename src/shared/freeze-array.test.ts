import { isDeepStrictEqual } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { freezeArray, isStableArray } from "./freeze-array";

afterEach(() => vi.unstubAllEnvs());

it("freezes in development builds so a mutation of a shared array fails", () => {
  vi.stubEnv("DEV", true);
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

it("keeps the production tag out of copies, inheritance and equality", () => {
  vi.stubEnv("DEV", false);
  const tagged = freezeArray([1, 2]);
  expect(isStableArray(Object.assign([], tagged))).toBe(false);
  expect(isStableArray([...tagged])).toBe(false);
  expect(isStableArray(structuredClone(tagged))).toBe(false);
  expect(isStableArray(Object.create(tagged))).toBe(false);
  expect(tagged).toEqual([1, 2]);
  expect(isDeepStrictEqual(tagged, [1, 2])).toBe(true);
  expect(Object.keys(tagged)).toEqual(["0", "1"]);
  expect(JSON.stringify(tagged)).toBe("[1,2]");
  const [tag] = Object.getOwnPropertySymbols(tagged);
  expect(tag && Object.getOwnPropertyDescriptor(tagged, tag)).toMatchObject({
    enumerable: false,
    writable: false,
    configurable: false,
  });
});

it("accepts frozen and non-extensible input in production builds", () => {
  vi.stubEnv("DEV", false);
  const frozen = Object.freeze([1, 2]);
  expect(freezeArray(frozen)).toBe(frozen);
  expect(isStableArray(frozen)).toBe(true);
  const sealed = Object.preventExtensions([1, 2]);
  expect(freezeArray(sealed)).toBe(sealed);
  expect(isStableArray(sealed)).toBe(false);
  const items = freezeArray([1]);
  expect(freezeArray(items)).toBe(items);
});
