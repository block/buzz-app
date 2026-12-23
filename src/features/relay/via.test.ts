import { describe, expect, it } from "vitest";
import { viaLabel } from "./via";

describe("viaLabel", () => {
  it("accepts bounded labels and makes ambiguous or unsafe claims generic", () => {
    expect(viaLabel([["buzz:via", "Example Client"]])).toBe("Example Client");
    expect(
      viaLabel([
        ["buzz:via", "a"],
        ["buzz:via", "b"],
      ]),
    ).toBe("automation");
    expect(viaLabel([["buzz:via", "<unsafe>"]])).toBe("automation");
    expect(viaLabel([["buzz:via", "x".repeat(65)]])).toBe("automation");
    expect(viaLabel([["buzz:via", "hello", "extra"]])).toBe("automation");
    expect(viaLabel([["buzz:via", "étiquette"]])).toBe("automation");
    expect(viaLabel([])).toBeUndefined();
  });
});
