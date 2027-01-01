import { describe, expect, it } from "vitest";
import { abbreviatedPublicKey } from "../../shared/identity/public-key";
import { commandLabel, commandSummary, intentPeople } from "./contract";

const PK = "ab".repeat(32);
const NPUB = abbreviatedPublicKey(PK) ?? "";

describe("commandSummary", () => {
  it("names the target and role, with the role before the quoted name", () => {
    const summary = commandSummary(
      { kind: "operator_upsert", intent: { pubkey: PK, role: "moderator" } },
      (pubkey) => (pubkey === PK ? "Ada" : undefined),
    );
    expect(summary).toContain('"Ada"');
    expect(summary).toContain(NPUB);
    expect(summary.indexOf("moderator")).toBeLessThan(summary.indexOf('"Ada"'));
    expect(
      commandSummary({ kind: "operator_remove", intent: { pubkey: PK } }),
    ).toContain(NPUB);
    expect(
      commandSummary({ kind: "backfill_start", intent: { id: "notes" } }),
    ).toContain("notes");
    expect(
      commandSummary({ kind: "signer_mode", intent: { signers: 2 } }),
    ).toBe("Require a second operator's approval");
  });

  it("caps and escapes a misleading self-published name", () => {
    const name = `Alice (npub…a7k) moderator${" x".repeat(40)}\u202e`;
    const summary = commandSummary(
      { kind: "operator_upsert", intent: { pubkey: PK, role: "operator" } },
      () => name,
    );
    expect(summary.indexOf("operator")).toBeLessThan(summary.indexOf('"Alice'));
    expect(summary).toContain('…"');
    expect(summary).not.toContain("\u202e");
    expect(summary).toContain(NPUB);
  });

  it("summarizes renames only with every field, escaping controls", () => {
    const rename = {
      channel_id: "c1",
      expected_name: "old\u202e",
      new_name: "new",
      community_host: "x.example",
    };
    const summary = commandSummary({ kind: "channel_rename", intent: rename });
    expect(summary).toContain("c1");
    expect(summary).toContain("x.example");
    expect(summary).toContain("\\u202e");
    expect(summary).not.toContain("\u202e");
    const partial = commandSummary({
      kind: "channel_rename",
      intent: { channel_id: "c1", new_name: "new" },
    });
    expect(partial).not.toContain("undefined");
    expect(partial).toBe('{"channel_id":"c1","new_name":"new"}');
    expect(commandSummary({ kind: "future", intent: { a: "\u2066" } })).toBe(
      '{"a":"\\u2066"}',
    );
  });

  it("shows unknown kinds and malformed intents as their raw intent", () => {
    expect(commandSummary({ kind: "future_kind", intent: { a: 1 } })).toBe(
      '{"a":1}',
    );
    expect(commandSummary({ kind: "operator_remove", intent: {} })).toBe("{}");
    expect(commandLabel("future_kind")).toBe("future_kind");
    expect(commandLabel("backfill_start")).toBe("Start backfill");
    expect(commandLabel("nip_fi_allowlist")).not.toBe("nip_fi_allowlist");
  });
});

describe("intentPeople", () => {
  it("finds nested keys and lowercases them", () => {
    const upper = PK.toUpperCase();
    expect(
      intentPeople({
        pubkey: upper,
        grant: { target_pubkey: PK, list: [{ new_pubkey: upper }] },
        digest: "cd".repeat(32),
      }),
    ).toEqual([
      ["pubkey", PK],
      ["target_pubkey", PK],
      ["new_pubkey", PK],
    ]);
  });
});
