import { describe, expect, it } from "vitest";
import {
  agentOwnerLabel,
  knownOwnerName,
  managedByLabel,
  ownerNameLabel,
} from "./owner-label";

describe("owner labels", () => {
  it("names another person's agent and the viewer's own", () => {
    expect(agentOwnerLabel("sam", "me", "Sam")).toBe("Sam’s agent");
    expect(agentOwnerLabel("me", "me", "Me")).toBe("Your agent");
    expect(managedByLabel("Sam")).toBe("Managed by Sam");
    expect(ownerNameLabel("Sam", false)).toBe("Sam");
    expect(ownerNameLabel("Me", true)).toBe("Me (you)");
  });

  it("knows an owner's name only once it is real", () => {
    expect(knownOwnerName({ name: " Sam " })).toBe("Sam");
    expect(knownOwnerName({ name: "npub1…", nameIsFallback: true })).toBe(
      undefined,
    );
    expect(knownOwnerName({ name: "  " })).toBe(undefined);
    expect(knownOwnerName(undefined)).toBe(undefined);
  });
});
