import { useMemo } from "react";
import type { useAgentIdentities } from "../agents/use-known";
import type { RelaySession } from "../relay/session";
import type { ThreadView } from "../relay/threads";
import type { ComposerSeed } from "./MessageComposer";

/** Whom a thread's reply box starts addressed to. Every reply box of one
 * thread takes it from here, as they share a draft. */
export function useThreadSeed(
  session: RelaySession,
  snapshot: ReturnType<ThreadView["snapshot"]> | undefined,
  replyParent: string | undefined,
  agentIdentities: ReturnType<typeof useAgentIdentities>,
): ComposerSeed | undefined {
  // Only this level seeds the reply box: the root and the replies directly
  // under it. A branch's nested replies are its own level, as on mobile, even
  // before their parent's page loads.
  const root = snapshot?.root;
  const levelRows = useMemo(() => {
    const level = (snapshot?.replies ?? []).filter(
      (row) => !row.replyParentId || row.replyParentId === root?.id,
    );
    return root ? [root, ...level] : level;
  }, [root, snapshot?.replies]);
  // A reply is addressed to the viewer's own agent whose message it answers.
  // A chosen reply target decides alone, under its own key: one such an agent
  // wrote tags that agent, and anyone else's tags no one, whatever the
  // viewer's latest message tagged, so an untouched tag is withdrawn. With no
  // target the box answers the root: remembered agents follow the viewer's
  // latest message at this level, and before the viewer writes, a root one of
  // their agents wrote tags that agent, whoever else has replied. Rows
  // resumed from a closed view may hide the viewer's own message, and so may
  // missing older pages unless the lookup found none of theirs, so they never
  // seed the root's agent. That seed is keyed by
  // the root, so the agent's next reply doesn't bring back a tag the viewer
  // removed. A level that tags no one says so with an empty seed, not none,
  // so a dropped target's tag is withdrawn too; `awaited` marks one that only
  // stands in until the thread knows whom the reply answers. With no
  // target, undefined until the first page lands: the seeded root is not yet
  // the thread. A target still decides while older replies load or a read
  // fails, since its row can be on screen then.
  return useMemo((): ComposerSeed | undefined => {
    if (!snapshot || !root || (snapshot.status !== "ready" && !replyParent))
      return undefined;
    const ownAgent = (pubkey: string) =>
      agentIdentities.some(
        (choice) => choice.pubkey === pubkey && !choice.deleting,
      );
    // Their latest message may not be loaded: tag no one until that is known.
    // If it can't be, the loaded ones are the best evidence left.
    const earlier = snapshot.earlierOwn;
    const own =
      earlier === "pending"
        ? undefined
        : typeof earlier === "object"
          ? earlier
          : levelRows.filter((row) => row.authorId === session.viewer).at(-1);
    if (replyParent) {
      const target = snapshot.replies.find((row) => row.id === replyParent);
      // A target not loaded yet, or deleted, tags no one under a key of its
      // own, so the target's seed still applies once it is here.
      return {
        id: `${root.id}:${replyParent}${target ? "" : ":"}`,
        mentions: target && ownAgent(target.authorId) ? [target.authorId] : [],
        standIn: true,
        latest: own,
        ...(target ? {} : { awaited: true as const }),
      };
    }
    if (own) return own;
    return (earlier === "none" ||
      (earlier !== "pending" && !snapshot.canLoadMore && !snapshot.limited)) &&
      !snapshot.resumed &&
      ownAgent(root.authorId)
      ? { id: root.id, mentions: [root.authorId], standIn: true }
      : {
          id: `${root.id}:`,
          mentions: [],
          standIn: true,
          // The lookup, or the refresh of resumed rows, may still name someone.
          ...(earlier === "pending" || snapshot.resumed
            ? { awaited: true as const }
            : {}),
        };
  }, [snapshot, root, replyParent, levelRows, session.viewer, agentIdentities]);
}
