import type { ChannelSummary } from "../relay/contracts";

/** A linked conversation some of this conversation's readers can't open. */
export type InaccessibleLink = Readonly<{
  target: ChannelSummary;
  /** Readers here the linked conversation's signed roster leaves out. */
  people: readonly string[];
}>;

/** Signed metadata says only members can read it. Unconfirmed metadata grants
 * nothing either way, so it says nothing. */
const membersOnly = (channel: ChannelSummary) =>
  !channel.metadataPending &&
  !channel.metadataCached &&
  !channel.cached &&
  (!!channel.private ||
    !!channel.hidden ||
    channel.channelType === "dm" ||
    channel.visibility === "private");

const readers = (channel: ChannelSummary, viewer: string) =>
  channel.members?.length
    ? channel.members
    : channel.channelType === "dm" && channel.participants
      ? [viewer, ...channel.participants]
      : undefined;

/** Readers who aren't members of each linked conversation. Says nothing about
 * a linked conversation unless its roster is confirmed, so a prompt is never a
 * guess. */
export function linksUnreachableBy(
  present: readonly string[],
  linked: readonly string[],
  lookup: (channelId: string) => ChannelSummary | undefined,
  viewer: string,
  hereId?: string,
): readonly InaccessibleLink[] {
  return linked.flatMap((id) => {
    const target = id === hereId ? undefined : lookup(id);
    if (!target || !membersOnly(target) || !target.members?.length) return [];
    const inside = new Set(target.members);
    const people = [...new Set(present)].filter(
      (key) => key !== viewer && !inside.has(key),
    );
    return people.length ? [{ target, people }] : [];
  });
}

/** Members of `here`, and anyone this send adds to it, who aren't members of
 * each linked conversation. Says nothing unless `here`'s roster is confirmed.
 * An open `here` is skipped: anyone can read it, so no roster names its readers. */
export function inaccessibleLinks(
  here: ChannelSummary,
  linked: readonly string[],
  lookup: (channelId: string) => ChannelSummary | undefined,
  viewer: string,
  joining: readonly string[] = [],
): readonly InaccessibleLink[] {
  if (!membersOnly(here)) return [];
  const present = readers(here, viewer);
  if (!present) return [];
  return linksUnreachableBy(
    [...present, ...joining],
    linked,
    lookup,
    viewer,
    here.id,
  );
}
