import type { Agent, Agents } from "../../../features/agents/service";
import { wssOrigin } from "../../../features/communities/destination";
import { readView, writeView } from "../../../shared/view-state";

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

/** The chat step an earlier version of onboarding saved on this device. */
const legacyKey = (agent: string) => `onboarding-chat.v1:${agent}`;

/** Retires the chat steps an earlier version of onboarding saved for the
 * first agent: an avatar saved whose go-ahead never reached the agent is sent
 * once, with the same turn, and everything else is dropped, since the agent
 * now reads where the owner is from the chat. Answers false while the agent's
 * listing, which the go-ahead needs, hasn't loaded; a go-ahead that fails
 * throws, and both are tried again later. */
export async function retireLegacyChatSteps(
  agents: Agents,
  scope: string,
  pubkey: string,
  dm: string,
) {
  const saved = readView<unknown>(scope, legacyKey(pubkey), null);
  if (!saved || typeof saved !== "object") return true;
  if ((saved as { step?: unknown }).step === "continuing") {
    const agent = agents.find(pubkey);
    if (!agent) return false;
    await continueAfterAvatar(agents, agent, dm);
  }
  writeView(scope, legacyKey(pubkey), null);
  return true;
}
