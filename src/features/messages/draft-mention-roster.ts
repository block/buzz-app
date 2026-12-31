import { createContext } from "react";
import type { MentionRecipient } from "./mention-draft";

/** Composer-local candidates before a channel exists; delivery still validates membership. */
export type MentionRoster = {
  recipients: readonly MentionRecipient[];
  /** Set while the owner's sources are still loading, so a name may be
   * missing: the recipients once they settle. A pending mention outlives the
   * chooser that saw the partial roster and resolves against these. */
  pending?: Promise<readonly MentionRecipient[]> | undefined;
  /** The other member of the one-to-one DM the draft starts. Every message
   * there notifies them, so they can't be named without notifying them. */
  partner?: string | undefined;
  /** Set when the draft goes to a channel, whose members the recipients are,
   * so wording names a channel rather than a DM. Until its members are known,
   * or while the draft goes to nobody yet, nobody is called outside it. */
  channel?: { membersKnown: boolean } | undefined;
};

export const DraftMentionRoster = createContext<MentionRoster | undefined>(
  undefined,
);
