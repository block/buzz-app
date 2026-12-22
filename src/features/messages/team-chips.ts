import { profileKey } from "../profiles/target";
import type { ChannelMessage } from "../relay/contracts";
import type { TeamMention } from "../relay/team-mentions";
import type { renderedProfileMentionParts } from "./profile-mentions";

type Part = ReturnType<typeof renderedProfileMentionParts>[number];
/** A run of bound mentions shown as one chip for `team`. `text` is still the
 * members' names as written, and `names` is what each was called there. */
export type TeamPart = Part & {
  team?: TeamMention;
  names?: ReadonlyMap<string, string>;
};

/** A message names each member of a team it tags; this shows a run of those
 * mentions as the team. The run is exactly the team's members, each once and
 * in any order, with one space between. Anything else stays separate mentions,
 * so no one can be shown under a team the text doesn't name them for. */
export function collapseTeams(
  parts: readonly Part[],
  row: Partial<Pick<ChannelMessage, "teamMentions" | "attachmentSeams">>,
): readonly TeamPart[] {
  // A team inside a larger one never splits the larger one's run.
  const teams = [...(row.teamMentions ?? [])].sort(
    (a, b) => b.members.length - a.members.length,
  );
  if (!teams.length) return parts;
  const used = new Set<TeamMention>();
  const shown: TeamPart[] = [];
  let offset = 0;
  for (let index = 0; index < parts.length; ) {
    const matches = teams.flatMap((team) => {
      const run = parts.slice(index, index + team.members.length * 2 - 1);
      const names = runNames(run, team);
      const text = run.map((part) => part.text).join("");
      // Attachment removal must not join text the author wrote apart.
      return names &&
        !row.attachmentSeams?.some(
          (seam) => offset < seam && seam < offset + text.length,
        )
        ? [{ team, names, text, length: run.length }]
        : [];
    });
    // Two teams of the same people each get their own run.
    const match =
      matches.find(
        ({ team, length }) => length === matches[0]?.length && !used.has(team),
      ) ?? matches[0];
    const part = parts[index] as Part;
    if (match) used.add(match.team);
    shown.push(
      match ? { text: match.text, team: match.team, names: match.names } : part,
    );
    offset += (match ?? part).text.length;
    index += match?.length ?? 1;
  }
  return shown;
}

/** What `run` calls each member of `team`, when it names exactly them. */
function runNames(run: readonly Part[], team: TeamMention) {
  if (run.length < team.members.length * 2 - 1) return;
  const names = new Map<string, string>();
  for (const [index, { text, target }] of run.entries()) {
    if (index % 2) {
      if (target || text !== " ") return;
      continue;
    }
    const key = target && profileKey(target);
    if (!key || !team.members.includes(key) || names.has(key)) return;
    names.set(key, text.slice(1).replace(/ \([0-9a-f]{64}\)$/i, ""));
  }
  return names;
}

/** A team chip in copied HTML: the team it is, for this app's paste to vet.
 * The HTML's text is its members' names, as a message says them. */
export const copiedTeam = (
  members: readonly Readonly<{ pubkey: string; name: string }>[],
  name: string,
) =>
  JSON.stringify({
    name,
    members: members.map(({ pubkey, name }) => ({ pubkey, name })),
  });
