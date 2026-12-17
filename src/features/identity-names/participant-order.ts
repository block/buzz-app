import { publishStable } from "../../shared/freeze-array";
import { formatPublicKey } from "../../shared/identity/public-key";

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

/** The agents a DM's name leaves out: its agents, when a person is in it too.
 * A sidebar row lists them after the name, so DMs with the same people and
 * different agents read differently. */
export function dmUnnamedAgents(
  participants: readonly string[],
  profiles: ReadonlyMap<string, { isAgent?: true | undefined }>,
): readonly string[] {
  const agents = participants.filter((key) => profiles.get(key)?.isAgent);
  return agents.length < participants.length ? agents : [];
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

export type DmDisambiguatingAgent = {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
};

/** Unnamed agents for visible DMs, sorted alphabetically by display name.
 * With `onlyCollisions` (default `true`, for Cmd-K), unique people-only labels
 * get no entry; with `onlyCollisions: false` (for the sidebar), every mixed DM
 * lists its unnamed agents. DMs sharing a people-only label resolve agent names
 * against the union of their participants so distinct same-name agents qualify. */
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
  options?: { readonly onlyCollisions?: boolean | undefined },
): ReadonlyMap<string, readonly DmDisambiguatingAgent[]> {
  const onlyCollisions = options?.onlyCollisions ?? true;
  const groups = new Map<string, (typeof dms)[number][]>();
  for (const dm of dms) {
    const key = dm.name.toLocaleLowerCase();
    const group = groups.get(key);
    if (group) group.push(dm);
    else groups.set(key, [dm]);
  }
  const result = new Map<string, readonly DmDisambiguatingAgent[]>();
  for (const group of groups.values()) {
    if (onlyCollisions && group.length < 2) continue;
    const withAgents = group.flatMap((dm) => {
      const agents = dmUnnamedAgents(dm.participants ?? [], profiles);
      return agents.length ? [{ dm, agents }] : [];
    });
    if (!withAgents.length) continue;
    const candidates =
      group.length > 1
        ? publishStable([
            ...new Set(group.flatMap((dm) => dm.participants ?? [])),
          ])
        : withAgents[0]?.dm.participants;
    for (const { dm, agents } of withAgents) {
      const items = agents
        .map((id) => ({
          id,
          name: resolveName(
            id,
            profiles.get(id)?.name ?? formatPublicKey(id) ?? id,
            candidates,
          ),
          archived: isArchived(id),
        }))
        .sort(
          (a, b) =>
            collator.compare(a.name, b.name) || a.id.localeCompare(b.id),
        );
      result.set(dm.id, items);
    }
  }
  return result;
}
