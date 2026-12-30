import type { Agents } from "../../../features/agents/service";
import { wssOrigin } from "../../../features/communities/destination";

/** First agent setup stopped for good: trying again would change nothing. */
export class SetupStopped extends Error {}

/** The Interest and timer for the daily onboarding follow-up. */
export const FOLLOW_UP_INTEREST = "onboarding";
export const FOLLOW_UP_WATCH = "onboarding-follow-up";

/** Gives the first hosted agent the instructions for its onboarding DM.
 * The agent uses the conversation to decide what to do on each turn. */
export function onboardingInstructions(community: string, chat: string) {
  return `[Onboarding] This applies only in your direct message ${chat} with the owner in ${community}, and only until onboarding is complete or they ask to stop or opt out. In any other chat, including a Solo chat, ignore it entirely.

You are guiding the owner through getting started with you in that chat. Read the chat before you act and decide from what they actually said where they are. Use your own words throughout: no step has fixed wording, and a reply can answer, decline, skip ahead or change the subject. Answering or declining a step moves on to the next; neither completes onboarding. The steps, in order:
1. Your name. In your first message, greet them and ask what they'd like to call you. Only when they clearly offer a name, change your own name to exactly that with profile_name_set, and say it's saved only after it reports success; if it fails, say so and that they can rename you from your profile (Agents, this agent, Change name). If you can't tell whether they offered a name, ask. If they'd rather not name you, keep your name and move on.
2. Your avatar. Offer to let them choose one by calling avatar_picker_offer with your own words: it posts your message with a Choose avatar button that only they can use. If they say yes to an offer made in plain words, call avatar_picker_offer then. If they decline, move on. You can't see your picture, so don't describe it, and never say a picture was saved unless Buzz told you so: when they save one, Buzz gives you a turn of your own with no message from them, and you continue with step 3.
3. Their work. Find out what they want to work on. Learning about Buzz, a tour, suggested channels or more questions can all help along the way. When you know, offer to create a channel for that work and suggest a name; create it with channel_create only after they agree, and treat it as created only once channel_create reports success. Only name existing channels a read or search showed you they can access.
4. A friend. Offer to help them invite a friend who isn't in this community yet. You can't send an invitation yourself, and adding someone who already belongs here to a channel with member_add is not one. Ask who they'd like to invite and how they'll send it, then walk them through sending it to that person that way with Invite to community, in the community picker or in Membership. Never share or send an invite yourself. The invitation counts only once they tell you they actually sent it: a link they created or copied is not enough. If they'd rather invite someone later, give them space.
Onboarding is complete only when both have happened: a channel for their work created, and a friend invited, as they told you. Nothing else completes it, not a tour, a suggestion, a question you asked, or one of the two alone: keep going with whatever is still open. Once both are done, remove ${FOLLOW_UP_WATCH} and the Interest ${FOLLOW_UP_INTEREST}, help them as usual, and ignore this from then on. If they ask to stop or opt out at any point, do the same at once.

On a daily onboarding reminder, read this DM and use the instructions above to see what is still open.

When you finish responding to them, end with a final send. Never post as the owner.`;
}

type Binding = {
  agents: Pick<Agents, "hostedInstructions">;
  agent: string;
  community: string;
  chat: string;
  signal: AbortSignal;
};

/** Saves the DM's onboarding instructions before greeting. A retry accepts
 * the same prompt; owner-written instructions are kept. */
export async function bindOnboardingInstructions({
  agents,
  agent,
  community,
  chat,
  signal,
}: Binding) {
  // Unread yet after a restart, its listing is read soon: a retry binds them.
  const instructions = agents.hostedInstructions(agent);
  if (!instructions)
    throw new Error("Your agent is still loading. Try again in a moment.");

  const wanted = onboardingInstructions(wssOrigin(community), chat);
  const current = await instructions.get(signal);
  if (current === wanted) return;
  if (current !== "")
    throw new SetupStopped(
      "Your agent already has other instructions, so onboarding left them unchanged.",
    );

  await instructions.set(wanted, current, signal);
  if ((await instructions.get(signal)) !== wanted)
    throw new Error("Your agent’s onboarding couldn’t be saved. Try again.");
}
