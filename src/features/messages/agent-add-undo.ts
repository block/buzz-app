import { administerMember } from "../channel-members/administration";
import type { RelaySession } from "../relay/session";
import {
  conversationWorkStops,
  type WorkStopAgents,
} from "../agents/work-stop";

/** How long Undo keeps stopping the agent's work in the channel: the message
 * that added it may still be on its way to the agent when Undo is clicked. */
export const UNDO_STOP_WINDOW_MS = 20_000;
const ATTEMPTS = 3;

type Activity = NonNullable<RelaySession["agentActivity"]>;

/**
 * Stops every turn `agent` runs in `channelId` for a while, through the same
 * controls as Stop. A turn that starts after Undo, because its mention was
 * still queued, is stopped when its activity appears. Returns a dispose.
 */
export function stopAgentWork(
  activity: Activity | undefined,
  agents: WorkStopAgents | undefined,
  agent: string,
  channelId: string,
  windowMs = UNDO_STOP_WINDOW_MS,
) {
  if (!activity) return () => {};
  const tries = new Map<string, number>();
  const running = new Set<string>();
  const check = () => {
    const controls = conversationWorkStops(
      activity.snapshot(channelId),
      agent,
      channelId,
      undefined,
      activity,
      agents,
    );
    for (const { control } of controls) {
      const count = tries.get(control.key) ?? 0;
      if (running.has(control.key) || count >= ATTEMPTS) continue;
      tries.set(control.key, count + 1);
      running.add(control.key);
      new Promise<unknown>((resolve) => resolve(control.interrupt()))
        .then(
          // A hosted stop that found nothing running may meet the turn later.
          (result) => {
            if (result === false) tries.set(control.key, count);
          },
          () => {},
        )
        .finally(() => {
          running.delete(control.key);
          if (!disposed) check();
        });
    }
  };
  let disposed = false;
  const unsubscribe = activity.subscribe(check, channelId);
  const timer = setTimeout(dispose, windowMs);
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    unsubscribe();
  }
  check();
  return dispose;
}

/** Undo for an automatic agent add: stop its work here, then take it out of
 * the channel. Resolves once the relay confirms the removal. */
export async function undoAgentAdd(
  session: Pick<RelaySession, "memberAdministration" | "agentActivity">,
  agents: WorkStopAgents | undefined,
  channelId: string,
  agent: string,
) {
  // Started first, so a turn already running stops while the removal settles.
  stopAgentWork(session.agentActivity, agents, agent, channelId);
  const result = await administerMember(
    session.memberAdministration,
    channelId,
    agent,
    (role) => (role ? { expectedRole: role, role: "remove" } : undefined),
    "Couldn't read this channel's members. Try again.",
  );
  if (result.status === "failed")
    throw new Error(result.error ?? "Couldn't remove the agent.");
  if (result.status === "uncertain")
    throw new Error("The removal isn't confirmed yet. Check the member list.");
}
