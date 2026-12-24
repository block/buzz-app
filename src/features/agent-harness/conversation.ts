// The conversation before a turn's message, as every harness but Codex shows
// it to its agent. Each harness says which messages its session has seen.
import { CONTEXT_LIMIT } from "../../bundled/claude-code/prompt";
import type { AgentReads, ChannelFacts } from "../agents/reads";
import type { EventData } from "../relay/events";
import { readSubthread } from "../relay/subthread";
import { threadReference } from "../relay/thread-reference";
import { readAuthorNames } from "./author-names";

/** How long a turn waits for the conversation before going without it. */
const CONVERSATION_READ_TIMEOUT_MS = 4_000;
const CHAT = [9, 40002];

/** Picks the messages after `seen`, the newest its session was shown. A session
 * already has its own replies; a new one, at 0, is shown them too. */
export const unseenAfter =
  (seen: number, pubkey: string) => (earlier: readonly EventData[]) =>
    earlier.filter(
      (item) => item.created_at > seen && (!seen || item.pubkey !== pubkey),
    );

/** Reads the messages before `event` in its thread, or in its channel when
 * `topLevel` or a DM, with the names of the people in them. One that cannot
 * be read in time is empty: the turn runs without it. */
export async function readConversation(
  reads: AgentReads | undefined,
  {
    label,
    event,
    channelId,
    channel,
    topLevel,
    resumed = false,
    route,
    owed = [],
    unseen,
  }: Readonly<{
    /** The harness, as its log names it. */
    label: string;
    event: EventData;
    channelId: string;
    channel: Pick<ChannelFacts, "dm" | "starting"> | undefined;
    topLevel: boolean;
    /** Given again after a reload stopped it: messages after it count too. */
    resumed?: boolean | undefined;
    /** The subthread of `root` under `parent` the turn is in, if any. */
    route?: Readonly<{ root: string; parent: string }> | undefined;
    /** Messages to read by id, however far back they are. */
    owed?: readonly string[] | undefined;
    /** Those of the messages, oldest first, that the session was not shown. */
    unseen: (earlier: readonly EventData[]) => readonly EventData[];
  }>,
) {
  const thread = threadReference(event);
  const rootId = route?.root ?? thread?.rootId ?? event.id;
  const inThread = !!(thread || (resumed && !channel?.dm)) && !topLevel;
  const window = inThread || channel?.dm || topLevel;
  let earlier: readonly EventData[] = [];
  // A chat its owner is still creating has nothing earlier to read.
  if (reads && !channel?.starting && (window || owed.length))
    try {
      const signal = AbortSignal.timeout(CONVERSATION_READ_TIMEOUT_MS);
      const roots = [...new Set([rootId, ...(route ? [route.parent] : [])])];
      const inChannel = { "#h": [channelId] };
      const events = await reads.read(
        [
          ...(inThread
            ? [
                { ids: roots, ...inChannel, limit: roots.length },
                { kinds: CHAT, ...inChannel, "#e": [rootId], limit: 200 },
              ]
            : window
              ? [{ kinds: CHAT, ...inChannel, limit: CONTEXT_LIMIT + 1 }]
              : []),
          ...(owed.length
            ? [{ ids: [...owed], ...inChannel, limit: owed.length }]
            : []),
        ],
        signal,
      );
      earlier = [...new Map(events.map((item) => [item.id, item])).values()]
        .filter(
          (item) =>
            CHAT.includes(item.kind) &&
            item.tags.some(
              ([name, value]) => name === "h" && value === channelId,
            ) &&
            item.id !== event.id &&
            (resumed || item.created_at <= event.created_at),
        )
        .sort((a, b) => a.created_at - b.created_at);
      if (route && event.id !== route.parent)
        earlier = (
          await readSubthread(
            earlier,
            { channel: channelId, root: route.root, anchor: route.parent },
            CHAT,
            (filters) => reads.read(filters, signal),
          )
        ).events;
    } catch (error) {
      earlier = [];
      console.warn(`${label} could not read the conversation`, error);
    }
  const context = unseen(earlier);
  const signingAuthority = reads?.workflowAuthority();
  const names = await readAuthorNames(
    reads,
    [event, ...context.slice(-CONTEXT_LIMIT)],
    signingAuthority,
  );
  return {
    /** Whether it is the event's thread, not its channel, that was read. */
    inThread,
    context,
    total: earlier.length + 1,
    names,
    ...(signingAuthority ? { signingAuthority } : {}),
  };
}
