/** One chip that tags a saved team: the body says `@name`, and the message
 * tags each member as usual. Teams are private to their owner, so the tag
 * carries the name and who was tagged at send time, never a team id. */
export const TEAM_MENTION_TAG = "buzz:team";

export type TeamMention = Readonly<{
  name: string;
  members: readonly string[];
}>;

const HEX64 = /^[0-9a-f]{64}$/;
/** One line, at most 256 characters, with no control or bidirectional
 * override characters: the same rule as a composer chip's label. */
const teamName = (name: unknown): name is string =>
  typeof name === "string" &&
  !!name.trim() &&
  name.length <= 256 &&
  !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name);

/** `["buzz:team", name, ...members]` for each team, one per name. Throws on a
 * team no reader would keep, so a send never carries a tag that says less
 * than the composer showed. */
export function teamMentionTags(teams: readonly TeamMention[]): string[][] {
  const seen = new Set<string>();
  return teams.flatMap(({ name, members }) => {
    if (seen.has(name)) return [];
    seen.add(name);
    const unique = [...new Set(members)];
    if (
      !teamName(name) ||
      !unique.length ||
      unique.length > 32 ||
      unique.some((key) => !HEX64.test(key))
    )
      throw new Error(`The team @${name} can't be tagged. Pick it again.`);
    return [[TEAM_MENTION_TAG, name, ...unique]];
  });
}

/** The teams a message tags. A member counts only when the same message also
 * tags them with `p` or `mention`, so a team tag can't name anyone the message
 * didn't; a team left with none, or a second tag for a name, is dropped. */
export function readTeamMentions(
  tags: readonly (readonly string[])[],
): readonly TeamMention[] {
  const tagged = new Set(
    tags.flatMap(([name, value]) =>
      (name === "p" || name === "mention") && value && HEX64.test(value)
        ? [value]
        : [],
    ),
  );
  const teams = new Map<string, TeamMention>();
  for (const [kind, name, ...members] of tags) {
    if (kind !== TEAM_MENTION_TAG || !teamName(name) || teams.has(name))
      continue;
    const kept = [...new Set(members)].filter((key) => tagged.has(key));
    if (kept.length && kept.length <= 32)
      teams.set(name, Object.freeze({ name, members: Object.freeze(kept) }));
  }
  return [...teams.values()];
}
