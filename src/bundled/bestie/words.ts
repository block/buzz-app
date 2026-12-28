import { useFirstAgentRollout } from "../../features/agents/first-agent-rollout";
import type { Agents } from "../../features/agents/service";
import { called } from "./onboarding";

/** How Bestie names itself: "Bestie" as Buzz always has, or, in the
 * first-agent onboarding rollout, "your agent". */
export type BestieWords = Readonly<{
  title: string;
  loading: string;
  unavailable: string;
  opensOnceConnected: string;
  chooseCommunity: string;
  chatOpensOnceConnected: string;
  chooseCommunityToChat: string;
  goneDescription: string;
  chooserTitle: string;
  chooserDescription: string;
  chooserTrigger: string;
  saving: string;
  conversationTabs: string;
  panelTabs: string;
  choosingAgain: string;
  message(name: string): string;
}>;

export const BESTIE_WORDS: BestieWords = Object.freeze({
  title: "Bestie",
  loading: "Loading your Bestie…",
  unavailable: "Your Bestie is unavailable",
  opensOnceConnected: "Your Bestie opens once this community is connected.",
  chooseCommunity: "Choose a community to continue with your Bestie.",
  chatOpensOnceConnected:
    "Your bestie conversation opens once this community is connected.",
  chooseCommunityToChat: "Choose a community to chat with your bestie.",
  goneDescription:
    "Choose an eligible agent, or create one to make your new Bestie.",
  chooserTitle: "Choose your bestie agent",
  chooserDescription:
    "Choose the agent you want close at hand. Your Bestie gets a pinned DM and is selected for new Solo chats.",
  chooserTrigger: "Choose your bestie",
  saving: "Saving your Bestie…",
  conversationTabs: "Bestie conversation tabs",
  panelTabs: "Bestie panel tabs",
  choosingAgain:
    "As you create more agents, you can change who shows up there by making a different one your Bestie.",
  message: (name) => `Message ${name}`,
});

export const AGENT_WORDS: BestieWords = Object.freeze({
  title: "Your agent",
  loading: "Loading your agent…",
  unavailable: "Your agent is unavailable",
  opensOnceConnected: "Your agent opens once this community is connected.",
  chooseCommunity: "Choose a community to continue with your agent.",
  chatOpensOnceConnected:
    "Your agent’s conversation opens once this community is connected.",
  chooseCommunityToChat: "Choose a community to chat with your agent.",
  goneDescription:
    "Choose an eligible agent, or create one to keep close at hand.",
  chooserTitle: "Choose your agent",
  chooserDescription:
    "Choose the agent you want close at hand. It gets a pinned chat and is selected for new Solo chats.",
  chooserTrigger: "Choose your agent",
  saving: "Saving your agent…",
  conversationTabs: "Agent conversation tabs",
  panelTabs: "Agent panel tabs",
  choosingAgain:
    "As you create more agents, you can choose which one shows up there.",
  message: (name) => `Message ${called(name)}`,
});

export const bestieWords = (rollout: boolean) =>
  rollout ? AGENT_WORDS : BESTIE_WORDS;

export function useBestieWords(agents: Agents) {
  return bestieWords(useFirstAgentRollout(agents));
}
