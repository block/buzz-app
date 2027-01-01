import { describe, expect, it } from "vitest";
import type { CommandDto } from "../../features/relay-staff/contract";
import { createPending } from "./pending";

const command = (id: string) => ({ id }) as CommandDto;
const ids = (pending: ReturnType<typeof createPending>) => [
  ...pending.commands().keys(),
];

describe("pending commands", () => {
  it("keeps a proposal accepted after a list was sent", () => {
    const pending = createPending();
    const read = pending.send();
    pending.proposed(command("a"));
    pending.listed(read, []);
    expect(ids(pending)).toEqual(["a"]);
  });

  it("keeps the first start when a second is proposed before either reload returns", () => {
    const pending = createPending();
    pending.proposed(command("a"));
    const first = pending.send();
    pending.proposed(command("b"));
    const second = pending.send();
    pending.listed(first, []);
    pending.listed(second, [command("a"), command("b")]);
    expect(ids(pending).sort()).toEqual(["a", "b"]);
  });

  it("lets a newer list drop a command an older one can't bring back", () => {
    const pending = createPending();
    pending.proposed(command("a"));
    const slow = pending.send();
    const fast = pending.send();
    pending.listed(fast, []);
    pending.listed(slow, [command("a")]);
    expect(ids(pending)).toEqual([]);
  });

  it("a list sent before a decision can't restore the command", () => {
    const pending = createPending();
    pending.proposed(command("a"));
    const read = pending.send();
    pending.decided("a");
    pending.listed(read, [command("a")]);
    expect(ids(pending)).toEqual([]);
  });

  it("a failed read after the command settled leaves it gone", () => {
    const pending = createPending();
    pending.proposed(command("a"));
    pending.listed(pending.send(), []);
    pending.send(); // fails: never listed
    expect(ids(pending)).toEqual([]);
  });

  it("a delayed pending reply can't bring back a cancelled command", () => {
    const pending = createPending();
    pending.listed(pending.send(), [command("a")]);
    pending.decided("a");
    pending.listed(pending.send(), []);
    pending.proposed(command("a"));
    expect(ids(pending)).toEqual([]);
  });
});
