// A conversation's transcript in a tab of its own. The app opens and keeps
// the tab; the agent type's Activity section draws the transcript in it.
import { type ComponentProps, createContext, useContext } from "react";
import { TerminalWindowIcon } from "../../shared/design-system/icons";
import { PanelSubview } from "../panels/PanelSubview";
import { usePanelTabTitle } from "../panels/PanelWorkspace";
import type { TranscriptAddress } from "../profiles/target";
import type { ConversationRow } from "./AgentConversations";

/** Set in a tab that shows one transcript and nothing else: its agent's name
 * and the session it names. */
export const TranscriptTab = createContext<
  Readonly<{ name: string; address: TranscriptAddress }> | undefined
>(undefined);

/** Opens a listed session's transcript in its own tab. False where the host
 * has no tabs for it, so the list shows it over itself instead. */
export const OpenTranscriptTab = createContext<
  (row: ConversationRow) => boolean
>(() => false);

/** Where a listed session's transcript is: its conversation, or its row for
 * one started outside any. */
export const rowAddress = (agent: string, row: ConversationRow) => ({
  agent,
  channelId: (!row.community && row.channelId) || undefined,
  rootId: row.root,
  key: row.title ? row.key : undefined,
});

/** The row at `address`, however its agent keeps sessions now. */
export const rowAt = <T extends ConversationRow>(
  rows: readonly T[],
  address: TranscriptAddress,
) =>
  rows.find((row) => {
    const { channelId, rootId, key } = rowAddress(address.agent, row);
    return (
      channelId === address.channelId &&
      rootId === address.rootId &&
      key === address.key
    );
  });

/** A transcript over its list, or filling and naming the tab it has. */
export function TranscriptSubview(props: ComponentProps<typeof PanelSubview>) {
  const tab = useContext(TranscriptTab);
  return tab ? (
    <TabContent title={`${tab.name} · ${props.title}`}>
      {props.children}
    </TabContent>
  ) : (
    <PanelSubview {...props} />
  );
}

const icon = <TerminalWindowIcon size="1rem" />;
function TabContent({ title, children }: ComponentProps<"section">) {
  usePanelTabTitle(title ?? "", icon);
  // The transcript has its own padding.
  return (
    <section className="-m-4" aria-label={title}>
      {children}
    </section>
  );
}
