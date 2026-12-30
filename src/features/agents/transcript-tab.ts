// A conversation's transcript in a tab of its own. The app opens and keeps
// the tab; the agent type's Activity section draws the transcript in it.
import { createContext } from "react";
import type { ConversationRow } from "./AgentConversations";

type NamedRow = Readonly<{
  key?: string | undefined;
  channelId?: string | undefined;
  rootId?: string | undefined;
}>;
type Tab = Readonly<{ row?: NamedRow | undefined }>;
/** Set in a tab that shows one transcript and nothing else. `row` names a
 * listed session no conversation leads to now: a timer's by its `key`, or one
 * from before the agent kept its sessions another way by its place. The host
 * checked that the owner can read its `channelId`. */
export const TranscriptTab = createContext<Tab | undefined>(undefined);

/** The channel `row`'s session belongs to, when it belongs to one. */
export const rowChannel = (row: ConversationRow) =>
  (!row.community && row.channelId) || undefined;

/** The row a tab names, in the channel that was checked for it. */
export const tabRow = <T extends ConversationRow>(
  rows: readonly T[],
  { key, channelId, rootId }: NamedRow,
) =>
  rows.find(
    (row) =>
      rowChannel(row) === channelId &&
      (key === undefined ? !row.title && row.root === rootId : row.key === key),
  );

/** Opens a listed session's transcript in its own tab. False where the host
 * has no tabs for it, so the list shows it over itself instead. */
export const OpenTranscriptTab = createContext<
  (row: ConversationRow) => boolean
>(() => false);
