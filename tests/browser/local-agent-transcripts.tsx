// The fixture agent's stored sessions, listed and read as a local harness's
// are: only the conversations the owner can read, and a transcript on request.
import { useSyncExternalStore } from "react";
import {
  AgentConversations,
  type ConversationRow,
} from "../../src/features/agents/AgentConversations";
import { useOpenedSession } from "../../src/features/agents/OpenedConversation";
import { TranscriptPanel } from "../../src/features/agents/TranscriptPanel";
import { ownerReads } from "../../src/features/agents/reads";
import type { AgentViewProps } from "../../src/features/agents/service";
import type { RelayData } from "../../src/features/relay/service";

let rows: readonly ConversationRow[] | undefined;
const listeners = new Set<() => void>();
const reads: Record<string, number> = {};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const transcriptControls = {
  /** Replaces the agent's sessions; until then it shows published turns. */
  sessions(next: readonly ConversationRow[]) {
    rows = next;
    for (const listener of listeners) listener();
  },
  /** How often each session's transcript was read. */
  reads: () => ({ ...reads }),
};

export const useSessions = () => useSyncExternalStore(subscribe, () => rows);

export function StoredSessions({
  relay,
  sessions,
  agent,
  conversation,
  initialTranscript,
  close,
}: AgentViewProps & {
  relay: RelayData;
  sessions: readonly ConversationRow[];
}) {
  useSyncExternalStore(relay.subscribe, relay.snapshot);
  const owner = ownerReads(relay, agent.pubkey);
  const readable = sessions
    .filter((row) => owner?.ownerReadable(row.channelId))
    .map((row) => ({ ...row, ...owner?.channelLabel(row.channelId) }));
  const opened = useOpenedSession(
    readable,
    conversation,
    async () => undefined,
  );
  return (
    <AgentConversations
      harness="Tester"
      conversation={conversation}
      initialTranscript={initialTranscript}
      close={close}
      opened={opened}
      rows={readable}
      status={() => "Working"}
      empty="No conversations yet."
      transcript={(row) => (
        <TranscriptPanel
          key={row.key}
          agent={agent}
          readKey={row.key}
          read={async () => {
            reads[row.key] = (reads[row.key] ?? 0) + 1;
            return {
              turns: [
                {
                  turnId: row.key,
                  channelId: row.channelId,
                  threadRootId: row.root ?? null,
                  triggeringEventIds: [],
                  newSession: true,
                  config: [],
                  startedAt: 1_700_000_000_000,
                  partial: false,
                  items: [
                    {
                      type: "message",
                      id: `${row.key}-reply`,
                      at: 1_700_000_000_000,
                      text: `Transcript of ${row.key}`,
                    },
                  ],
                },
              ],
            };
          }}
          working
          refreshWhileWorking
          reading="Reading the transcript…"
          failed="Could not read the transcript"
          missing={<p>No transcript.</p>}
        />
      )}
    />
  );
}
