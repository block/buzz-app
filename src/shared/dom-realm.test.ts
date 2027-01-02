// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { isElement, isNode } from "./dom-realm";

describe("dom-realm", () => {
  it("recognizes nodes from another window's realm", () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const other = frame.contentDocument;
    if (!other) throw new Error("iframe has no document");
    const element = other.createElement("div");
    const text = other.createTextNode("x");
    expect(element instanceof Element).toBe(false);
    expect(isElement(element)).toBe(true);
    expect(isNode(text)).toBe(true);
    expect(isElement(text)).toBe(false);
    frame.remove();
  });

  it("rejects values that aren't nodes", () => {
    expect(isNode(null)).toBe(false);
    expect(isNode(window)).toBe(false);
    expect(isElement({ nodeType: "1" })).toBe(false);
  });
});
