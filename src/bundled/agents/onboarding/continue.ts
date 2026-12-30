import type { Agent, Agents } from "../../../features/agents/service";
import { wssOrigin } from "../../../features/communities/destination";

/** A saved avatar's go-ahead in flight, by DM: it finishes across a remount
 * and a retry shares it. */
const dispatched = new Map<string, Promise<void>>();

/** Has the agent go on with onboarding in its DM once its avatar saved, as a
 * turn of its own: nothing is posted as the owner. Its provider runs the same
 * turn for every retry. */
export function continueAfterAvatar(agents: Agents, agent: Agent, dm: string) {
  const sending = dispatched.get(dm);
  if (sending) return sending;
  const sent = askAfterAvatar(agents, agent, dm).finally(() => {
    if (dispatched.get(dm) === sent) dispatched.delete(dm);
  });
  dispatched.set(dm, sent);
  return sent;
}

async function askAfterAvatar(agents: Agents, agent: Agent, dm: string) {
  const greet = agents.types().find((type) => type.key === agent.type)?.remote
    ?.welcome?.greet;
  if (!greet) throw new Error("Your agent can’t be told from here.");
  const result = await greet({
    pubkey: agent.pubkey,
    community: wssOrigin(agent.relay),
    solo: dm,
    afterAvatar: true,
    signal: new AbortController().signal,
  });
  if (
    result.status !== "started" ||
    result.agent !== agent.pubkey ||
    result.solo !== dm
  )
    throw new Error("Your agent couldn’t be told yet. Try again.");
}
