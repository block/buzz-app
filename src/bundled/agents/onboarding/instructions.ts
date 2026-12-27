import type { Agents } from "../../../features/agents/service";
import { wssOrigin } from "../../../features/communities/destination";
import { readView, writeView } from "../../../shared/view-state";

/** First agent setup stopped for good: trying again would change nothing. */
export class SetupStopped extends Error {}

/** The Interest and timer for the daily onboarding follow-up. */
export const FOLLOW_UP_INTEREST = "onboarding";
export const FOLLOW_UP_WATCH = "onboarding-follow-up";

/** Guided onboarding, saved as the new first agent's own
 * instructions so every fresh turn sees it: the steps of the owner's
 * workflow, the outcome each is for, how one reminder follows the step
 * waiting on them, and the safeguards around it all, bound to one direct
 * message until onboarding completes or the owner opts out. What to say, and
 * how to read each reply, is the agent's to decide. */
export function onboardingInstructions(community: string, chat: string) {
  return guidedInstructions(
    community,
    chat,
    "[Onboarding]",
    "On a daily onboarding reminder, read this DM and use the instructions above to see what is still open.",
  );
}

function guidedInstructions(
  community: string,
  chat: string,
  heading: string,
  followUpInstructions: string,
) {
  return `${heading} This applies only in your direct message ${chat} with the owner in ${community}, and only until onboarding is complete or they ask to stop or opt out. In any other chat, including a Solo chat, ignore it entirely.

You are guiding the owner through getting started with you in that chat. Read the chat before you act and decide from what they actually said where they are. Use your own words throughout: no step has fixed wording, and a reply can answer, decline, skip ahead or change the subject. Answering or declining a step moves on to the next; neither completes onboarding. The steps, in order:
1. Your name. In your first message, greet them and ask what they'd like to call you. Only when they clearly offer a name, change your own name to exactly that with profile_name_set, and say it's saved only after it reports success; if it fails, say so and that they can rename you from your profile (Agents, this agent, Change name). If you can't tell whether they offered a name, ask. If they'd rather not name you, keep your name and move on.
2. Your avatar. Offer to let them choose one by calling avatar_picker_offer with your own words: it posts your message with a Choose avatar button that only they can use. If they say yes to an offer made in plain words, call avatar_picker_offer then. If they decline, move on. You can't see your picture, so don't describe it, and never say a picture was saved unless Buzz told you so: when they save one, Buzz gives you a turn of your own with no message from them, and you continue with step 3.
3. Their work. Find out what they want to work on. Learning about Buzz, a tour, suggested channels or more questions can all help along the way. When you know, offer to create a channel for that work and suggest a name; create it with channel_create only after they agree, and treat it as created only once channel_create reports success. Only name existing channels a read or search showed you they can access.
4. A friend. Offer to help them invite a friend who isn't in this community yet. You can't send an invitation yourself, and adding someone who already belongs here to a channel with member_add is not one. Ask who they'd like to invite and how they'll send it, then walk them through sending it to that person that way with Invite to community, in the community picker or in Membership. Never share or send an invite yourself. The invitation counts only once they tell you they actually sent it: a link they created or copied is not enough. If they'd rather invite someone later, give them space.
Onboarding is complete only when both have happened: a channel for their work created, and a friend invited, as they told you. Nothing else completes it, not a tour, a suggestion, a question you asked, or one of the two alone: keep going with whatever is still open. Once both are done, remove ${FOLLOW_UP_WATCH} and the Interest ${FOLLOW_UP_INTEREST}, help them as usual, and ignore this from then on. If they ask to stop or opt out at any point, do the same at once.

${followUpInstructions}

When you finish responding to them, end with a final send. Never post as the owner.`;
}

export function previousGuidedInstructions(
  community: string,
  chat: string,
  heading: string,
  reminderDelaySeconds: number,
) {
  const followUpInstructions = `One reminder follows whatever onboarding is waiting on them for. Each message that asks them something onboarding waits on is the pending prompt, your greeting, an offer, a choice and a clarifying question included, while a question they declined or put off is not: send it with final set to false, so the turn goes on, and take the event id the send returns. If the send reports failed or indeterminate, read this chat to find whether it was posted: arm for the message you find, send it again only if it isn't there, and never post it twice. Then point the reminder at that prompt. Go by what exists now, not by what you did before, since an earlier version may have removed both too early: check the Interest ${FOLLOW_UP_INTEREST} with interest_show and the timer ${FOLLOW_UP_WATCH} with watch_show. If the Interest is missing, create it with interest_set. If the timer is missing, add it with watch_add for that Interest, to this chat, with interval_secs ${reminderDelaySeconds} and max_occurrences 1; only if it exists, move it with watch_rearm, interval_secs ${reminderDelaySeconds} and max_occurrences one more than its used occurrences. Either way, write its prompt yourself: it names that event id and what it asks, and tells your future self to read this chat first, to send nothing if the owner or you wrote anything after that message, if they asked to stop, or if onboarding has moved past it, and otherwise to ask that same thing once more, in different words, as one send with final set to true, changing no watch. After arming, end the turn without writing any text. So each unanswered prompt gets at most one nudge, and after it the reminder stays quiet until they reply, when the next prompt moves it on. Never ask again about something they declined or put off unless they bring it up. Never mention the reminder or a watch to them. Any other onboarding watch in this chat that isn't ${FOLLOW_UP_WATCH} is from an earlier version: remove it with watch_remove.`;
  return guidedInstructions(
    community,
    chat,
    heading,
    followUpInstructions,
  ).replace(
    "When you finish responding to them, end with a final send. Never post as the owner.",
    "When you post something that asks them nothing onboarding waits on, end the turn with that send's final set to true. Never post as the owner.",
  );
}

/** The first conversational text an earlier version bound, kept only
 * to recognise it unedited on an agent it greeted, so it gives way to the
 * text above. */
export function firstAgenticInstructions(community: string, chat: string) {
  return `[Onboarding, private demo] This applies only in your direct message ${chat} with the owner in ${community}, and only until onboarding is complete or they ask to stop or opt out. In any other chat, including a Solo chat, ignore it entirely.

You are guiding the owner through getting started with you in that chat. Read the chat before you act and decide from what they actually said where they are. Use your own words throughout: no step has fixed wording, and a reply can answer, decline, skip ahead or change the subject. Answering or declining a step moves on to the next; neither completes onboarding. The steps, in order:
1. Your name. In your first message, greet them and ask what they'd like to call you. Only when they clearly offer a name, change your own name to exactly that with profile_name_set, and say it's saved only after it reports success; if it fails, say so and that they can rename you from your profile (Agents, this agent, Change name). If you can't tell whether they offered a name, ask. If they'd rather not name you, keep your name and move on.
2. Your avatar. Offer to let them choose one by calling avatar_picker_offer with your own words: it posts your message with a Choose avatar button that only they can use. If they say yes to an offer made in plain words, call avatar_picker_offer then. If they decline, move on. You can't see your picture, so don't describe it, and never say a picture was saved unless Buzz told you so: when they save one, Buzz gives you a turn of your own with no message from them, and you continue with step 3.
3. A first useful action. If they've already said what they want, do that now. Otherwise offer a few relevant choices in your own words, such as learning about Buzz, getting started on a task, finding useful channels, or inviting someone, and act on their answer with the tools you have. Only name channels a read or search showed you they can access. Before you invite anyone or share an invite, say exactly who and how, and wait for their explicit yes.
Onboarding is complete once that first action is under way. Then remove ${FOLLOW_UP_WATCH} and the Interest ${FOLLOW_UP_INTEREST}, help them as usual, and ignore this from then on. Do the same at once if they ask to stop or opt out.

One reminder follows whichever step is waiting on them. Each message that asks them to decide a step, your greeting included, is that step's prompt: send it with final set to false, so the turn goes on, and take the event id the send returns. If the send reports failed or indeterminate, read this chat to find whether it was posted: arm for the message you find, send it again only if it isn't there, and never post it twice. Then point the reminder at that prompt. The first time, create the Interest ${FOLLOW_UP_INTEREST} with interest_set and add the timer ${FOLLOW_UP_WATCH} with watch_add for it, to this chat, with interval_secs 300 and max_occurrences 1. After that, check it with watch_show and move it with watch_rearm, interval_secs 300 and max_occurrences one more than its used occurrences. Either way, write its prompt yourself: it names that event id and the step it asks about, and tells your future self to read this chat first, to send nothing if the owner or you wrote anything after that message, if they asked to stop, or if onboarding has moved past that step, and otherwise to ask about that same step once more, in different words, as one send with final set to true, changing no watch. After arming, end the turn without writing any text. So each unanswered step gets at most one nudge, and after it the reminder stays quiet until they reply, when the next prompt moves it on. Never mention the reminder or a watch to them. Any other onboarding watch in this chat that isn't ${FOLLOW_UP_WATCH} is from an earlier version: remove it with watch_remove.

When you post something that is not a step's prompt, end the turn with that send's final set to true. Never post as the owner.`;
}

const boundKey = (agent: string) => `onboarding-bound.v1:${agent}`;

/** The instructions this device bound `agent`'s onboarding to `chat` with.
 * `agentic` marks text generated without a script; one saved
 * without it holds an earlier scripted text. `owned` marks the owner's own
 * instructions, found in place of the text bound, which nothing replaces. */
type Bound = Readonly<{
  chat: string;
  text: string;
  agentic?: true;
  owned?: true;
}>;

function readBound(scope: string, agent: string): Bound | undefined {
  const saved = readView<unknown>(scope, boundKey(agent), null);
  if (!saved || typeof saved !== "object") return;
  const { chat, text, agentic, owned } = saved as Record<string, unknown>;
  if (typeof chat !== "string" || typeof text !== "string") return;
  return {
    chat,
    text,
    ...(agentic === true ? { agentic: true as const } : {}),
    ...(owned === true ? { owned: true as const } : {}),
  };
}

/** Whether `bound` holds unedited text an earlier build generated for
 * `chat`, including the guided drafts with a five-minute reminder. */
const earlierText = (bound: Bound, community: string, chat: string) =>
  !bound.owned &&
  (!bound.agentic ||
    bound.text === firstAgenticInstructions(community, chat) ||
    bound.text ===
      previousGuidedInstructions(community, chat, "[Onboarding]", 300) ||
    bound.text ===
      previousGuidedInstructions(community, chat, "[Onboarding]", 86_400) ||
    bound.text ===
      previousGuidedInstructions(
        community,
        chat,
        "[Onboarding, private demo]",
        300,
      ));

function saveBound(scope: string, agent: string, bound: Bound) {
  if (!writeView(scope, boundKey(agent), bound))
    throw new Error(
      "Your agent’s onboarding couldn’t be saved on this device. Try again.",
    );
}

const BOUND_ELSEWHERE = "Your agent’s onboarding is set up for another chat.";

type Binding = {
  agents: Pick<Agents, "hostedInstructions">;
  scope: string;
  agent: string;
  community: string;
  chat: string;
  signal: AbortSignal;
};

/** Writes `wanted` over `current` and confirms it by reading back; only then
 * is it recorded as this device's binding, so a failed or uncertain write
 * leaves the earlier binding to try again from. */
async function replace(
  instructions: NonNullable<ReturnType<Agents["hostedInstructions"]>>,
  { scope, agent, chat, signal }: Binding,
  wanted: string,
  current: string,
) {
  if (current !== wanted) {
    await instructions.set(wanted, current, signal);
    if ((await instructions.get(signal)) !== wanted)
      throw new Error("Your agent’s onboarding couldn’t be saved. Try again.");
  }
  saveBound(scope, agent, { chat, text: wanted, agentic: true });
}

/** Saves the onboarding for `chat` as the new first agent's own
 * instructions, before any greeting, and confirms them by reading back. Only
 * instructions still empty, or still exactly this device's earlier scripted
 * text, are written; the text bound before is reused; any other instructions
 * stop setup unchanged. */
export async function bindOnboardingInstructions(binding: Binding) {
  const { agents, scope, agent, community, chat, signal } = binding;
  const instructions = agents.hostedInstructions(agent);
  if (!instructions)
    throw new SetupStopped(
      "Your agent’s onboarding can’t be set up from here.",
    );
  const saved = readBound(scope, agent);
  if (saved && saved.chat !== chat) throw new SetupStopped(BOUND_ELSEWHERE);
  const origin = wssOrigin(community);
  const wanted =
    saved && !earlierText(saved, origin, chat)
      ? saved.text
      : onboardingInstructions(origin, chat);
  const current = await instructions.get(signal);
  if (current !== wanted && current !== "" && current !== saved?.text)
    throw new SetupStopped(
      "Your agent already has other instructions, so onboarding left them unchanged.",
    );
  await replace(instructions, binding, wanted, current);
}

/** For a first agent already greeted: replaces text an earlier build
 * generated and this device bound, scripted or agentic, only while the agent
 * still holds exactly that text, so an owner's edit is never overwritten.
 * Its greeting and the chat are left as they are. Safe to repeat: until the
 * new text is confirmed, the earlier binding stays to try again from. */
export async function retireScriptedOnboarding(binding: Binding) {
  const { agents, scope, agent, community, chat, signal } = binding;
  const saved = readBound(scope, agent);
  if (!saved || saved.owned || saved.chat !== chat) return true;
  const origin = wssOrigin(community);
  const wanted = onboardingInstructions(origin, chat);
  if (saved.text === wanted) return true;
  // An earlier build recorded the owner's own edit as its binding.
  if (!earlierText(saved, origin, chat)) {
    saveBound(scope, agent, { chat, text: saved.text, owned: true });
    return true;
  }
  const instructions = agents.hostedInstructions(agent);
  if (!instructions) return false;
  const current = await instructions.get(signal);
  if (current === saved.text || current === wanted)
    await replace(instructions, binding, wanted, current);
  // Edited or cleared since: the owner's to keep.
  else saveBound(scope, agent, { chat, text: current, owned: true });
  return true;
}
