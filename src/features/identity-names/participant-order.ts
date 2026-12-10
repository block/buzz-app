// One collator: localeCompare with options builds a collator per comparison.
const collator = new Intl.Collator(undefined, { sensitivity: "base" });

/** DM labels list people alphabetically, ignoring case, so one conversation
 * reads the same on every surface and is findable by any member's name. */
export function sortParticipantNames(names: readonly string[]): string[] {
  return [...names].sort(collator.compare);
}

/** Who a DM's name lists: its people, never agents, unless no other person is
 * in it. Member counts and lists still include agents. A profile not loaded
 * yet counts as a person until it says otherwise. */
export function dmNamedParticipants(
  participants: readonly string[],
  profiles: ReadonlyMap<string, { isAgent?: true | undefined }>,
): readonly string[] {
  const people = participants.filter((key) => !profiles.get(key)?.isAgent);
  return people.length ? people : participants;
}

/** What a DM shows as its avatar: its one other member's face, or how many
 * members it has, agents included, so a 1:1 never looks like a DM with that
 * person and their agent. Undefined for notes to self. */
export function dmIdentity(
  participants: readonly string[],
): { face: string } | { count: number } | undefined {
  const [face] = participants;
  if (face === undefined) return undefined;
  return participants.length === 1 ? { face } : { count: participants.length };
}

/** Agent participants omitted from a DM's people-only name. Empty when no
 * person is in the DM (in which case agents are already in its name). */
export function dmUnnamedAgents(
  participants: readonly string[],
  profiles: ReadonlyMap<string, { isAgent?: true | undefined }>,
): readonly string[] {
  const people = participants.filter((key) => !profiles.get(key)?.isAgent);
  if (!people.length) return [];
  return participants.filter((key) => profiles.get(key)?.isAgent);
}

export type DmDisambiguatingAgent = {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
};

/** For DMs that share a people-only label with another visible DM, list the
 * unnamed agents that tell them apart, sorted alphabetically by display name.
 * Unique labels get no entry. */
export function dmDisambiguatingAgents(
  dms: readonly {
    readonly id: string;
    readonly name: string;
    readonly participants?: readonly string[] | undefined;
  }[],
  profiles: ReadonlyMap<
    string,
    { isAgent?: true | undefined; name?: string | undefined }
  >,
  isArchived: (id: string) => boolean,
  resolveName: (
    id: string,
    fallback: string,
    candidates?: readonly string[],
  ) => string,
): ReadonlyMap<string, readonly DmDisambiguatingAgent[]> {
  const counts = new Map<string, number>();
  for (const dm of dms) {
    const key = dm.name.toLocaleLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const result = new Map<string, readonly DmDisambiguatingAgent[]>();
  for (const dm of dms) {
    if ((counts.get(dm.name.toLocaleLowerCase()) ?? 0) < 2) continue;
    const agents = dmUnnamedAgents(dm.participants ?? [], profiles);
    if (!agents.length) continue;
    const items = agents
      .map((id) => ({
        id,
        name: resolveName(
          id,
          profiles.get(id)?.name ?? id.slice(0, 10),
          dm.participants,
        ),
        archived: isArchived(id),
      }))
      .sort(
        (a, b) => collator.compare(a.name, b.name) || a.id.localeCompare(b.id),
      );
    result.set(dm.id, items);
  }
  return result;
}
