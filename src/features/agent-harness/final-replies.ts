import type { AgentHandle } from "../agents/types";
import { threadChannel, threadReference } from "../relay/thread-reference";

/** Where a reply lands: a channel's thread, or its top level. */
const place = (channel: string, root: string | undefined) =>
  `${channel}/${root ?? ""}`;

/** The mentions each conversation took in, until each settles, and whether a
 * final reply already answered each: a stopping host warns only the rest. */
export class FinalReplies {
  private readonly open = new Map<
    string,
    Set<{ place: string; answered: boolean }>
  >();

  /** A mention handed to `conversation`, replied to in `root` of `channel`
   * (its top level without one), until it settles. */
  add(conversation: string, channel: string, root: string | undefined) {
    const mention = { place: place(channel, root), answered: false };
    const open = this.open.get(conversation) ?? new Set();
    this.open.set(conversation, open.add(mention));
    return {
      answered: () => mention.answered,
      settle: () => {
        open.delete(mention);
        if (!open.size && this.open.get(conversation) === open)
          this.open.delete(conversation);
      },
    };
  }

  /** For one tool call in `conversation`: `handle` noting what it posts, and
   * `answer`, which a successful final message calls to mark the mentions
   * open as the call began where it posted. */
  call(conversation: string | undefined, handle: AgentHandle) {
    const open = [...((conversation && this.open.get(conversation)) || [])];
    const posted = new Set<string>();
    return {
      handle: Object.create(handle, {
        publish: {
          value: async (...args: Parameters<AgentHandle["publish"]>) => {
            const sent = await handle.publish(...args);
            const { kind, tags = [] } = args[0];
            const channel = threadChannel({ tags });
            if (kind === 9 && channel)
              posted.add(place(channel, threadReference({ tags })?.rootId));
            return sent;
          },
        },
      }) as AgentHandle,
      answer: () => {
        for (const mention of open)
          if (posted.has(mention.place)) mention.answered = true;
      },
    };
  }
}
