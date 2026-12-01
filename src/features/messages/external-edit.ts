import { composerMarkdown } from "./composer-markdown";
import { readComposerDocument } from "./composer-document";
import { documentEditorDraft } from "./document-editor-markdown";
import type { MentionDraft, MentionRecipient } from "./mention-draft";

type Mode = "chat" | "document";

/** The draft body an outside editor may change, as Markdown, with the
 * recipients its `@Name`s may come back as. Chat cards, GIFs, a forward and
 * attachments stay in the composer. A string is why the draft can't be lent. */
export function lendDraftBody(
  draft: MentionDraft,
  mode: Mode,
): { body: string; recipients: readonly MentionRecipient[] } | string {
  if (draft.pending?.length)
    return "Wait for the mention you're typing to finish, then try again.";
  let chip = false;
  readComposerDocument(draft, [], mode).descendants((node) => {
    if (
      node.type.name === "token" &&
      (node.attrs.semantic || node.attrs.resource || node.attrs.pending)
    )
      chip = true;
  });
  if (chip)
    return "This draft has a chip that plain text can't keep. Remove it and try again.";
  const recipients = new Map<string, MentionRecipient>();
  for (const { pubkey, name, explicit } of draft.recipients) {
    const key = name.toLowerCase();
    const other = recipients.get(key);
    if (other && other.pubkey !== pubkey)
      return `Two people in this draft are named @${name}. Remove one, then try again.`;
    if (!other)
      recipients.set(key, { pubkey, name, ...(explicit ? { explicit } : {}) });
  }
  const body = composerMarkdown(
    {
      text: draft.text,
      recipients: draft.recipients,
      ...(draft.document ? { document: draft.document } : {}),
    },
    { mode, authored: true },
  );
  const lent = [...recipients.values()];
  // `@Sam` followed by "Westerman" reads back as `@Sam Westerman` when both
  // are mentioned: a round trip must not move a mention to someone else.
  const count = (draft: MentionDraft) => {
    const counts = new Map<string, number>();
    for (const { pubkey } of draft.recipients)
      counts.set(pubkey, (counts.get(pubkey) ?? 0) + 1);
    return counts;
  };
  const back = count(returnedDraftBody(body, lent, mode));
  for (const [pubkey, mentions] of count(draft))
    if ((back.get(pubkey) ?? 0) < mentions)
      return "A mention in this draft would read back as someone else's. Edit the text after it, then try again.";
  return { body, recipients: lent };
}

/** `markdown` as the composer's own blocks and marks. Only the lent
 * recipients' names become mentions again. */
export function returnedDraftBody(
  markdown: string,
  recipients: readonly MentionRecipient[],
  mode: Mode,
): MentionDraft {
  return documentEditorDraft(markdown, { mode, recipients });
}
