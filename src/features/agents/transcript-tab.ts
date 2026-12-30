// A conversation's transcript in a tab of its own. The app opens and keeps
// the tab; the agent type's Activity section draws the transcript in it.
import { createContext } from "react";
import type { ConversationRow } from "./AgentConversations";

type Tab = Readonly<{
  key?: string | undefined;
  channelId?: string | undefined;
}>;
/** Set in a tab that shows one transcript and nothing else. `key` names the
 * row of a session no conversation leads to, such as a timer's, and
 * `channelId` its channel, which the host checked the owner can read. */
export const TranscriptTab = createContext<Tab | undefined>(undefined);

/** The channel `row`'s session belongs to, when it belongs to one. */
export const rowChannel = (row: ConversationRow) =>
  (!row.community && row.channelId) || undefined;

/** The row `tab` names by its key, in the channel that was checked for it. */
export const tabRow = <T extends ConversationRow>(
  rows: readonly T[],
  tab: Tab,
) =>
  rows.find((row) => row.key === tab.key && rowChannel(row) === tab.channelId);

/** Opens a listed session's transcript in its own tab. False where the host
 * has no tabs for it, so the list shows it over itself instead. */
export const OpenTranscriptTab = createContext<
  (row: ConversationRow) => boolean
>(() => false);
