import { describe, expect, it } from "vitest";
import { npubEncode } from "nostr-tools/nip19";
import { readComposerSnapshot } from "./composer-document";
import { lendDraftBody, returnedDraftBody } from "./external-edit";
import type { MentionDraft, MentionRecipient } from "./mention-draft";

const sam = { pubkey: "a".repeat(64), name: "Sam" };
const samW = { pubkey: "b".repeat(64), name: "Sam Westerman" };
const lisa = { pubkey: "c".repeat(64), name: "Lisa" };

function lend(draft: MentionDraft) {
  const lent = lendDraftBody(draft, "chat");
  if (typeof lent === "string") throw new Error(lent);
  return lent;
}
const back = (markdown: string, recipients: readonly MentionRecipient[] = []) =>
  returnedDraftBody(markdown, recipients, "chat");
const roundTrip = (
  markdown: string,
  recipients: readonly MentionRecipient[] = [],
) => lend(back(markdown, recipients)).body;
const types = (draft: MentionDraft) => {
  const seen = new Set<string>();
  readComposerSnapshot(draft.document, "chat")?.descendants((node) => {
    seen.add(node.type.name);
    for (const mark of node.marks) seen.add(mark.type.name);
  });
  return seen;
};

describe("an outside editor's Markdown", () => {
  it.each([
    [
      "inline marks",
      "run `pnpm check` **now**, _then_ ~~later~~",
      ["code", "bold", "italic", "strike"],
    ],
    [
      "a list",
      "- one\n- two\n\n1. first\n2. second",
      ["bullet_list", "ordered_list"],
    ],
    ["a quote", "> quoted\n> lines", ["blockquote"]],
    ["a fence", "```ts\nconst a = 1;\n```", ["code_block"]],
    ["a link", "see [the docs](https://example.com)", ["link"]],
    [
      "line breaks and blank lines",
      "one\ntwo\n\nthree\n\n\nfour",
      ["hard_break"],
    ],
  ])("comes back as formatting: %s", (_name, markdown, formats) => {
    const draft = back(markdown);
    for (const format of formats) expect(types(draft)).toContain(format);
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it("keeps nested lists in the composer's own form", () => {
    const stable = roundTrip("- a\n- b\n  - nested");
    expect(types(back(stable))).toContain("list_item");
    expect(roundTrip(stable)).toBe(stable);
  });

  it("turns only the lent recipients' names back into mentions", () => {
    const draft = back("@Sam Westerman, @Sam and @Bart", [sam, samW]);
    expect(
      draft.recipients.map(({ pubkey, start, end }) => ({
        pubkey,
        start,
        end,
      })),
    ).toEqual([
      { pubkey: samW.pubkey, start: 0, end: 14 },
      { pubkey: sam.pubkey, start: 16, end: 20 },
    ]);
    expect(lend(draft)).toEqual({
      body: "@Sam Westerman, @Sam and @Bart",
      recipients: [samW, sam],
    });
  });

  it("comes back unchanged when the editor changed nothing", () => {
    const draft = back(
      "**hi** @Sam,\n\n- one `x`\n- two @Lisa\n\n> quoted\n\n# Title @Sam",
      [sam, lisa],
    );
    const again = back(lend(draft).body, [sam, lisa]);
    expect(again.text).toBe(draft.text);
    expect(again.recipients).toEqual(draft.recipients);
    expect(again.document).toEqual(draft.document);
  });

  it("keeps mentions in headings and tables, which stay text", () => {
    const draft = back("# Hi @Sam\n\n| who |\n|---|\n| @Lisa |", [sam, lisa]);
    expect(draft.recipients.map((item) => item.pubkey)).toEqual([
      sam.pubkey,
      lisa.pubkey,
    ]);
  });

  it("leaves names in code, links, URLs, words and escapes as text", () => {
    const markdown =
      "`@Sam` [@Sam](https://example.com) https://x.test/@Sam me@Sam @Samantha";
    expect(back(markdown, [sam]).recipients).toEqual([]);
    expect(roundTrip(markdown, [sam])).toBe(markdown);
    expect(back("\\@Sam and &amp; \\@Sam", [sam]).recipients).toEqual([]);
    expect(back("&amp; @Sam", [sam]).recipients).toHaveLength(1);
  });

  it("reads an explicit nostr link only to a lent recipient", () => {
    const link = (who: MentionRecipient) =>
      `[@${who.name}](nostr:${npubEncode(who.pubkey)})`;
    const draft = back(`${link(lisa)} ${link(sam)}`, [lisa]);
    expect(draft.recipients.map((item) => item.pubkey)).toEqual([lisa.pubkey]);
    expect(lend(draft).body).toBe(`@Lisa ${link(sam)}`);
  });

  it("formats mentions like the text around them, up to 32", () => {
    expect(types(back("**hi @Lisa**", [lisa]))).toEqual(
      new Set(["paragraph", "token", "bold", "text"]),
    );
    expect(
      back(Array(40).fill("@Lisa").join(" "), [lisa]).recipients,
    ).toHaveLength(32);
  });
});

describe("lending a draft", () => {
  it("lends the body without cards or GIFs", () => {
    const draft = {
      ...back("**hi** @Lisa", [lisa]),
      chatCards: ["buzz://x"],
      gifs: ["![gif](https://g.test/a.gif)"],
    };
    expect(lend(draft)).toEqual({ body: "**hi** @Lisa", recipients: [lisa] });
  });

  it.each([
    [
      "namesakes, which a name alone can't tell apart",
      back("@Sam @sam", [sam, { pubkey: "d".repeat(64), name: "sam" }]),
    ],
    [
      "a mention that would read back as someone else's",
      {
        text: "@Sam Westerman @Sam Westerman",
        recipients: [
          { ...sam, start: 0, end: 4 },
          { ...samW, start: 15, end: 29 },
        ],
      },
    ],
    [
      "a moved mention, even with a plain @Name to make up the count",
      {
        text: "@Sam Westerman, @Sam Westerman and @Sam",
        recipients: [
          { ...sam, start: 0, end: 4 },
          { ...samW, start: 16, end: 30 },
        ],
      },
    ],
    [
      "a mention that is still being resolved",
      { ...back("@Li"), pending: [{ id: "1", name: "Li", start: 0, end: 3 }] },
    ],
  ])("refuses %s", (_name, draft) => {
    expect(lendDraftBody(draft, "chat")).toEqual(expect.any(String));
  });
});
