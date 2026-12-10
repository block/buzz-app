import type { ChannelSummary, Profile } from "../relay/contracts";
import type { AgentLibrary } from "../agents/library";

export type MessageReference = {
  start: number;
  end: number;
  label: string;
  kind: "channel" | "person" | "agent";
  id: string;
  private?: true;
};

type ChannelIndex = {
  /** Positions in the channels array of each open channel by exact name. */
  byName: Map<string, number[]>;
  /** The distinct name lengths, shortest first. */
  lengths: number[];
  /** The first code unit of every non-empty name. */
  starts: Set<string>;
};
// The directory array stays the same object until a channel's name or state
// changes, so the index is built once per directory, not once per keystroke.
const channelIndexes = new WeakMap<readonly ChannelSummary[], ChannelIndex>();
function channelIndex(channels: readonly ChannelSummary[]) {
  const known = channelIndexes.get(channels);
  if (known) return known;
  const byName = new Map<string, number[]>();
  const starts = new Set<string>();
  channels.forEach((channel, position) => {
    if (channel.archived) return;
    // As `"#" + name` read it, so a channel without a name stays harmless.
    const name = String(channel.name);
    const same = byName.get(name);
    if (same) same.push(position);
    else byName.set(name, [position]);
    if (name) starts.add(name.charAt(0));
  });
  const lengths = [...new Set([...byName.keys()].map((name) => name.length))]
    .filter((length) => length > 0)
    .sort((a, b) => a - b);
  const index = { byName, lengths, starts };
  channelIndexes.set(channels, index);
  return index;
}

/**
 * The open channels whose `#name` the text contains, in directory order. A name
 * can hold spaces and punctuation, so each `#` probes the names that start
 * right after it rather than splitting the text into slugs.
 */
function mentionedChannels(text: string, channels: readonly ChannelSummary[]) {
  if (!text.includes("#")) return [];
  const { byName, lengths, starts } = channelIndex(channels);
  const found = new Set<number>();
  const empty = byName.get("");
  for (
    let hash = text.indexOf("#");
    hash >= 0;
    hash = text.indexOf("#", hash + 1)
  ) {
    const from = hash + 1;
    for (const position of empty ?? []) found.add(position);
    if (!starts.has(text.charAt(from))) continue;
    for (const length of lengths) {
      if (from + length > text.length) break;
      for (const position of byName.get(text.slice(from, from + length)) ?? [])
        found.add(position);
    }
  }
  return [...found].sort((a, b) => a - b).flatMap((at) => channels[at] ?? []);
}

/** Names are display evidence only. People must also have an explicit signed mention. */
export function messageReferences(
  text: string,
  mentions: readonly string[],
  profiles: ReadonlyMap<string, Profile>,
  channels: readonly ChannelSummary[],
  agents: AgentLibrary["identities"],
): MessageReference[] {
  // A warm public directory can name thousands of channels; keep only those
  // this text can reference before allocating candidates.
  const candidates = [
    ...mentionedChannels(text, channels).map((channel) => ({
      label: `#${channel.name}`,
      kind: "channel" as const,
      id: channel.id,
      ...(channel.private ? { private: true as const } : {}),
    })),
    ...mentions.flatMap((id) => {
      const agent = agents.find((entry) => entry.pubkey === id);
      const name = profiles.get(id)?.name ?? agent?.name;
      return name
        ? [
            {
              label: `@${name}`,
              id,
              kind: agent ? ("agent" as const) : ("person" as const),
            },
          ]
        : [];
    }),
  ];
  const unique = candidates
    .filter((candidate) => text.includes(candidate.label))
    .filter(
      (candidate) =>
        !candidates.some(
          (other) =>
            other.label === candidate.label && other.id !== candidate.id,
        ),
    )
    .sort((a, b) => b.label.length - a.label.length);
  const result: MessageReference[] = [];
  for (const candidate of unique) {
    let from = 0;
    while (from < text.length) {
      const start = text.indexOf(candidate.label, from);
      if (start < 0) break;
      const end = start + candidate.label.length;
      from = end;
      if (
        (start > 0 && !/[\s([{]/u.test(text[start - 1] ?? "")) ||
        (end < text.length && !/[\s.,!?;:)\]}]/u.test(text[end] ?? "")) ||
        result.some((entry) => start < entry.end && end > entry.start)
      )
        continue;
      result.push({ ...candidate, start, end });
    }
  }
  return result.sort((a, b) => a.start - b.start);
}
