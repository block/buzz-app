import { expect, it } from "vitest";
import { composerSchema, projectComposerDocument } from "./composer-document";
import { composerTokenText, type ComposerToken } from "./composer-token";
import { draftMessage } from "./draft-message";
import type { MentionDraft } from "./mention-draft";
import { MESSAGE_TOKENS_TAG } from "./message-tokens";

const honey = "a".repeat(64);
const ada = "b".repeat(64);
const skill: ComposerToken = {
  kind: "skill",
  id: "/example/skills/review/SKILL.md",
  label: "review",
  target: honey,
};

it("gives a draft's body, who it notifies, who it only names and its skill tags", () => {
  const { document } = projectComposerDocument(
    composerSchema.nodes.doc.create(
      null,
      composerSchema.nodes.paragraph.create(null, [
        composerSchema.text("@Honey use "),
        composerSchema.nodes.token.create({
          source: composerTokenText(skill),
          semantic: skill,
        }),
        composerSchema.text(" for @Ada "),
      ]),
    ),
  ).draft;
  const text = "@Honey use $review for @Ada ";
  const message = draftMessage({
    text,
    recipients: [{ pubkey: honey, name: "Honey", start: 0, end: 6 }],
    quiet: [{ pubkey: ada, name: "Ada", start: 23, end: 27, quiet: true }],
    document,
  } as MentionDraft);

  expect(message).toEqual({
    text: "@Honey use $review for @Ada",
    mentions: [honey],
    references: [ada],
    tags: [[MESSAGE_TOKENS_TAG, JSON.stringify([skill])]],
  });
});

it.each<[string, Partial<MentionDraft>]>([
  [
    "a forwarded message",
    {
      forward: {
        channelId: "channel",
        messageId: "c".repeat(64),
      } as unknown as NonNullable<MentionDraft["forward"]>,
    },
  ],
  [
    "a name still being looked up",
    { pending: [{ id: "1", name: "Honey", start: 0, end: 6 }] },
  ],
])("refuses %s rather than leave it out", (_, part) => {
  expect(() =>
    draftMessage({ text: "@Honey", recipients: [], ...part }),
  ).toThrow();
});
