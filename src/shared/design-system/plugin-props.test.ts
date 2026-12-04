// @vitest-environment jsdom
import { expect, it } from "vitest";

const modules = import.meta.glob<Record<string, unknown>>(
  ["./ui/*.tsx", "!./ui/*.test.tsx"],
  { eager: true },
);

const isObject = (value: unknown): value is Record<string, unknown> =>
  (typeof value === "object" || typeof value === "function") && value !== null;
const isProp = (value: unknown) =>
  isObject(value) && typeof value.read === "function";
const isList = (value: unknown) =>
  isObject(value) &&
  Object.values(value).length > 0 &&
  Object.values(value).every(isProp);
const isInternal = (value: unknown) =>
  isObject(value) &&
  typeof value.internal === "string" &&
  value.internal.trim() !== "";
/** A prop list, `internal(reason)`, or several of them by public name. */
const declares = (value: unknown) =>
  isList(value) ||
  isInternal(value) ||
  (isObject(value) &&
    Object.values(value).length > 0 &&
    Object.values(value).every((part) => isList(part) || isInternal(part)));

it("has every component file say what plugins get", () => {
  const files = Object.entries(modules).filter(([, exports]) =>
    Object.entries(exports).some(
      ([name, value]) => /^[A-Z]/.test(name) && isObject(value),
    ),
  );
  expect(files.length).toBeGreaterThan(0);
  expect(
    files
      .filter(([, exports]) => !declares(exports.plugin))
      .map(([path]) => path),
  ).toEqual([]);
});
