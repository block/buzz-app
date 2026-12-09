// Finds shared agents by name, then by who shared them, then by model, then
// by what their instructions say. Instructions are long prompts, so a typed
// word there must start a word ("pr" finds "PR reviews", not "prompt").
import { MatchRank, matchName } from "../search/match";
import type { SharedAgent } from "./shared-agents";

export type SharedAgentMatch = Readonly<{
  agent: SharedAgent;
  /** Lower is better; comparable across one search's results. */
  score: number;
  /** Code points of the agent's name that match, for underlining. */
  positions: readonly number[];
}>;

const Field = { name: 0, sharer: 1, model: 2, anywhere: 3 } as const;

const words = (text: string) => text.split(/\s+/).filter(Boolean);
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const startsAWord = (text: string, word: string) =>
  new RegExp(`(^|[^\\p{L}\\p{M}\\p{N}])${literal(word)}`, "u").test(text);

/** The agents matching `query`, best first; every agent, as given, when it is
 * blank. `sharer` names an agent's publisher, when known. */
export function searchSharedAgents(
  agents: readonly SharedAgent[],
  query: string,
  sharer: (pubkey: string) => string | undefined = () => undefined,
): SharedAgentMatch[] {
  const needle = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!needle)
    return agents.map((agent, index) => ({
      agent,
      score: index,
      positions: [],
    }));
  const typed = words(needle);
  return agents
    .flatMap((agent): SharedAgentMatch[] => {
      const name = matchName(agent.name, needle);
      if (name)
        return [
          {
            agent,
            score: Field.name * 10 + name.rank,
            positions: name.positions,
          },
        ];
      const by = sharer(agent.owner);
      const owner = by ? matchName(by, needle) : undefined;
      if (owner && owner.rank <= MatchRank.words)
        return [
          { agent, score: Field.sharer * 10 + owner.rank, positions: [] },
        ];
      if (agent.model.toLowerCase().includes(needle))
        return [{ agent, score: Field.model * 10, positions: [] }];
      const text = [agent.name, by, agent.model, agent.instructions]
        .filter(Boolean)
        .join("\n")
        .toLowerCase();
      return typed.every((word) => startsAWord(text, word))
        ? [{ agent, score: Field.anywhere * 10, positions: [] }]
        : [];
    })
    .sort(
      (a, b) => a.score - b.score || a.agent.name.localeCompare(b.agent.name),
    );
}
