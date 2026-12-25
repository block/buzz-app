import { afterEach, describe, expect, it } from "vitest";
import { sideWindowPick } from "./side-window";

describe("sideWindowPick", () => {
  afterEach(() => sideWindowPick.clear());

  it("goes back and forward through opened conversations", () => {
    sideWindowPick.open("a");
    sideWindowPick.open("b");
    sideWindowPick.open("c");
    sideWindowPick.go(-1);
    sideWindowPick.go(-1);
    expect(sideWindowPick.current()).toBe("a");
    sideWindowPick.go(-1);
    expect(sideWindowPick.current()).toBe("a");
    sideWindowPick.go(1);
    expect(sideWindowPick.current()).toBe("b");
  });

  it("drops the forward entries when a new conversation opens", () => {
    sideWindowPick.open("a");
    sideWindowPick.open("b");
    sideWindowPick.go(-1);
    sideWindowPick.open("c");
    expect(sideWindowPick.snapshot().history).toEqual(["a", "c"]);
    sideWindowPick.go(1);
    expect(sideWindowPick.current()).toBe("c");
  });

  it("ignores opening the conversation already shown", () => {
    sideWindowPick.open("a");
    sideWindowPick.open("a");
    expect(sideWindowPick.snapshot().history).toEqual(["a"]);
  });

  it("turns a started draft into its chat so Back skips the sent draft", () => {
    sideWindowPick.open("a");
    sideWindowPick.openDraft({ project: "work" });
    sideWindowPick.replace("b");
    expect(sideWindowPick.snapshot().history).toEqual(["a", "b"]);
  });
});
