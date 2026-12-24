// The conversation before a turn's message, as its agent is shown it. Each
// harness says which messages its session has seen; Codex reads its own window.
import { CONTEXT_LIMIT } from "../../bundled/claude-code/prompt";
import { attestedOwner } from "../agents/owner-attestation";
import type { AgentReads, ChannelFacts } from "../agents/reads";
import {
  type EventData,
  hasEventProof,
  type ReadFilter,
  type RelayEvent,
} from "../relay/events";
import { foldMessages, messageAuthor } from "../relay/fold";
import { readSubthread } from "../relay/subthread";
import { threadReference } from "../relay/thread-reference";
import { readAuthorNames } from "./author-names";
import { type ContextMessage, editedTags } from "./turn-records";

/** How long a turn waits for the conversation before going without it. */
const CONVERSATION_READ_TIMEOUT_MS = 4_000;
const CHAT = [9, 40002];
const CHANGES = [40003, 5, 9005];

/** Picks the messages after `seen`, the newest its session was shown. A session
 * already has its own replies; a new one, at 0, is shown them too. */
export const unseenAfter =
  (seen: number, pubkey: string) => (earlier: readonly EventData[]) =>
    earlier.filter(
      (item) => item.created_at > seen && (!seen || item.pubkey !== pubkey),
    );

/** Reads the edits and deletions of these messages. */
export async function readChanges(
  read: (filters: readonly ReadFilter[]) => Promise<readonly EventData[]>,
  channelId: string,
  messages: readonly EventData[],
) {
  if (!messages.length) return [];
  const found = await read([
    {
      kinds: CHANGES,
      "#h": [channelId],
      "#e": messages.map(({ id }) => id),
      limit: 500,
    },
  ]);
  return found.filter((item) => CHANGES.includes(item.kind));
}

/** The messages as their timeline shows them now: edited ones as their edits
 * leave them, deleted ones left out. An owner's change to their agent's
 * message counts once `reads` has the agent's profile. */
export async function currentMessages(
  channelId: string,
  messages: readonly EventData[],
  changes: readonly EventData[],
  reads?: Pick<AgentReads, "profile">,
  signingAuthority?: string,
): Promise<ContextMessage[]> {
  const owners = new Map<string, { owner: string; profile: RelayEvent }>();
  const authors = new Set(
    messages.map((message) => messageAuthor(message, signingAuthority)),
  );
  await Promise.all(
    [...authors].map(async (author) => {
      const profile = reads?.profile(author);
      if (!profile || !hasEventProof(profile)) return;
      const owner = await attestedOwner(profile);
      if (owner) owners.set(author, { owner, profile });
    }),
  );
  const raw = new Map([...messages, ...changes].map((item) => [item.id, item]));
  return foldMessages(channelId, "", [...messages, ...changes], {
    includeReplies: true,
    signingAuthority,
    agentOwner: (author) => {
      const verified = owners.get(author);
      return verified && reads?.profile(author) === verified.profile
        ? verified.owner
        : undefined;
    },
  }).flatMap((shown) => {
    const message = raw.get(shown.id);
    if (!message) return [];
    const edit = shown.editId ? raw.get(shown.editId) : undefined;
    return {
      ...message,
      content: shown.sourceContent ?? shown.content,
      tags: editedTags(
        message.tags,
        (edit ?? message).tags,
        (shown.emoji ?? []).map(({ shortcode, url }) => [
          "emoji",
          shortcode,
          url,
        ]),
      ).map((tag) => [...tag]),
      ...(edit ? { edit } : {}),
    };
  });
}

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
  let fresh: readonly EventData[] = [];
  let changes: readonly EventData[] = [];
  // A chat its owner is still creating has nothing earlier to read.
  if (reads && !channel?.starting && (window || owed.length))
    try {
      const signal = AbortSignal.timeout(CONVERSATION_READ_TIMEOUT_MS);
      const roots = [...new Set([rootId, ...(route ? [route.parent] : [])])];
      const read = (filters: readonly ReadFilter[]) =>
        reads.read(filters, signal);
      const inChannel = { "#h": [channelId] };
      const events = await read([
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
      ]);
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
            read,
          )
        ).events;
      fresh = unseen(earlier);
      changes = await readChanges(read, channelId, fresh);
    } catch (error) {
      earlier = [];
      fresh = [];
      console.warn(`${label} could not read the conversation`, error);
    }
  const signingAuthority = reads?.workflowAuthority();
  const names = await readAuthorNames(
    reads,
    [event, ...fresh, ...changes],
    signingAuthority,
  );
  const context = await currentMessages(
    channelId,
    fresh,
    changes,
    reads,
    signingAuthority,
  );
  return {
    /** Whether it is the event's thread, not its channel, that was read. */
    inThread,
    context,
    total: earlier.length - (fresh.length - context.length) + 1,
    names,
    ...(signingAuthority ? { signingAuthority } : {}),
  };
}
