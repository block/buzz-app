import type { EventData } from "./events";
import { hasViaClaim } from "./via";

// Signed events are immutable. Only a matching, untagged original clears the
// restriction; a new event object (including a resumed turn) must resolve again.
type Resolution = {
  channel: string;
  status: "untagged" | "automated" | "unknown";
  // The runner and Mesh share one signal; Retry supplies a fresh one even
  // when it reuses the event. Only an unresolved read needs this distinction.
  attempt?: AbortSignal;
};
const provenance = new WeakMap<object, Resolution>();

const uniqueTag = (event: Pick<EventData, "tags">, name: string) => {
  const tags = event.tags.filter(([key]) => key === name);
  return tags.length === 1 && tags[0]?.[1] ? tags[0][1] : undefined;
};

export function isAutomatedEvent(
  event: Pick<EventData, "tags"> & Partial<Pick<EventData, "kind">>,
): boolean {
  if (event.kind !== 40003) return hasViaClaim(event.tags ?? []);
  const resolved = provenance.get(event);
  return (
    resolved?.status !== "untagged" ||
    resolved.channel !== uniqueTag(event, "h")
  );
}

export function inheritEditProvenance<T extends EventData>(
  source: EventData,
  target: T,
): T {
  const value = provenance.get(source);
  if (value) provenance.set(target, value);
  return target;
}

export async function resolveEditProvenance(
  event: EventData,
  query: (filters: readonly object[]) => Promise<readonly EventData[]>,
  channelId: string,
  signal?: AbortSignal,
): Promise<boolean> {
  if (event.kind !== 40003) return hasViaClaim(event.tags);
  if (uniqueTag(event, "h") !== channelId) return true;
  await resolveEditProvenanceBatch([event], query, channelId, signal);
  return isAutomatedEvent(event);
}

export async function resolveEditProvenanceBatch(
  events: readonly EventData[],
  query: (filters: readonly object[]) => Promise<readonly EventData[]>,
  channelId: string,
  signal?: AbortSignal,
): Promise<void> {
  const pending: { event: EventData; id: string }[] = [];
  for (const event of new Set(events)) {
    const cached = provenance.get(event);
    if (
      event.kind !== 40003 ||
      (cached?.channel === channelId &&
        (cached.status !== "unknown" ||
          (!!signal && cached.attempt === signal)))
    )
      continue;
    if (hasViaClaim(event.tags)) {
      provenance.set(event, { channel: channelId, status: "automated" });
      continue;
    }
    const rawId = uniqueTag(event, "e");
    if (
      !rawId ||
      !/^[0-9a-f]{64}$/i.test(rawId) ||
      uniqueTag(event, "h") !== channelId
    ) {
      provenance.set(event, { channel: channelId, status: "unknown" });
      continue;
    }
    pending.push({ event, id: rawId.toLowerCase() });
  }
  if (!pending.length) return;
  const ids = [...new Set(pending.map(({ id }) => id))];
  try {
    const found = await query([
      { ids, kinds: [9], "#h": [channelId], limit: ids.length },
    ]);
    for (const { event, id } of pending) {
      const matches = found.filter(
        (original) =>
          original.id === id &&
          original.kind === 9 &&
          original.pubkey === event.pubkey &&
          uniqueTag(original, "h") === channelId,
      );
      const original = matches.length === 1 ? matches[0] : undefined;
      provenance.set(event, {
        channel: channelId,
        status: !original
          ? "unknown"
          : hasViaClaim(original.tags)
            ? "automated"
            : "untagged",
        ...(!original && signal ? { attempt: signal } : {}),
      });
    }
  } catch {
    for (const { event } of pending)
      provenance.set(event, {
        channel: channelId,
        status: "unknown",
        ...(signal ? { attempt: signal } : {}),
      });
  }
}
