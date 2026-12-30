// A conversation's transcript in a tab of its own. The app opens and keeps
// the tab; the agent type's Activity section draws the transcript in it.
import { createContext } from "react";
import type { ConversationRow } from "./AgentConversations";

/** Set in a tab that shows one transcript and nothing else. `key` names the
 * row of a session no conversation leads to, such as a timer's. */
export const TranscriptTab = createContext<
  Readonly<{ key?: string | undefined }> | undefined
>(undefined);

/** Opens a listed session's transcript in its own tab. False where the host
 * has no tabs for it, so the list shows it over itself instead. */
export const OpenTranscriptTab = createContext<
  (row: ConversationRow) => boolean
>(() => false);
