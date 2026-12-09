import { expect, it } from "vitest";
import { milliseconds } from "./milliseconds";

it("reads a CSS time in either unit, and nothing else", () => {
  expect(milliseconds("220ms")).toBe(220);
  expect(milliseconds(".22s")).toBe(220);
  expect(milliseconds("")).toBeNaN();
  expect(milliseconds("soon")).toBeNaN();
});
