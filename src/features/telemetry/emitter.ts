import type {
  TelemetrySubscriptionOptions,
  TelemetryTopics,
} from "./events.ts";
import type {} from "./search-events.ts";

type Entry<T> = {
  active: boolean;
  listener: (event: T) => void;
  communities?: ReadonlySet<string>;
};

export type TelemetryEmitterOptions<Topics extends object = TelemetryTopics> =
  Readonly<{
    /** Topics that only deliver to subscribers with an explicit `communities` allowlist. */
    requireCommunities?: readonly Extract<keyof Topics, string>[];
  }>;

const accepts = (
  entry: { communities?: ReadonlySet<string> },
  community?: string,
  requireCommunities = false,
) => {
  if (entry.communities) {
    return community !== undefined && entry.communities.has(community);
  }
  return !requireCommunities;
};

export function normalizeCommunities(
  options?: TelemetrySubscriptionOptions,
): ReadonlySet<string> | undefined {
  if (
    options == null ||
    (typeof options !== "object" && typeof options !== "function") ||
    !("communities" in options)
  ) {
    return undefined;
  }
  const raw = options.communities;
  return new Set(
    Array.isArray(raw)
      ? raw.filter((value): value is string => typeof value === "string")
      : [],
  );
}

export function createTelemetryEmitter<Topics extends object = TelemetryTopics>(
  options?: TelemetryEmitterOptions<Topics>,
) {
  const topics = new Map<string, Set<Entry<unknown>>>();
  const revisions = new Map<string, number>();
  const required = new Set<string>(options?.requireCommunities);

  const entriesFor = (topic: string) => {
    let set = topics.get(topic);
    if (!set) {
      set = new Set();
      topics.set(topic, set);
    }
    return set;
  };

  const bump = (topic: string) => {
    revisions.set(topic, (revisions.get(topic) ?? 0) + 1);
  };

  return {
    hasListeners<K extends Extract<keyof Topics, string>>(
      topic: K,
      community?: string,
    ) {
      const entries = topics.get(topic);
      if (!entries?.size) return false;
      const requireCommunities = required.has(topic);
      if (community === undefined) {
        if (!requireCommunities) return true;
        for (const entry of entries) {
          if (entry.communities?.size) return true;
        }
        return false;
      }
      for (const entry of entries) {
        if (accepts(entry, community, requireCommunities)) return true;
      }
      return false;
    },
    revision<K extends Extract<keyof Topics, string>>(topic: K) {
      return revisions.get(topic) ?? 0;
    },
    subscribe<K extends Extract<keyof Topics, string>>(
      topic: K,
      listener: (event: Topics[K]) => void,
      options?: TelemetrySubscriptionOptions,
    ) {
      const entries = entriesFor(topic);
      const communities = normalizeCommunities(options);
      const entry: Entry<unknown> = {
        active: true,
        listener: listener as (event: unknown) => void,
        ...(communities ? { communities } : {}),
      };
      entries.add(entry);
      bump(topic);
      return () => {
        if (!entry.active) return;
        entry.active = false;
        entries.delete(entry);
        if (!entries.size) topics.delete(topic);
        bump(topic);
      };
    },
    /** Snapshot identities, not callbacks alone: disposed/replaced consumers
     * cannot receive late events from in-flight work. */
    capture<K extends Extract<keyof Topics, string>>(
      topic: K,
      community?: string,
    ) {
      const entries = topics.get(topic);
      if (!entries?.size) return;
      const requireCommunities = required.has(topic);
      const captured = [...entries].filter((entry) =>
        accepts(entry, community, requireCommunities),
      );
      if (!captured.length) return;
      return (payload: Topics[K]) => {
        if (!captured.some((entry) => entry.active)) return;
        Object.freeze(payload);
        for (const entry of captured) {
          if (!entry.active) continue;
          try {
            const result: unknown = entry.listener(payload);
            if (
              result != null &&
              (typeof result === "object" || typeof result === "function") &&
              typeof (result as PromiseLike<unknown>).then === "function"
            ) {
              void Promise.resolve(result).catch(() => {
                /* Telemetry must not break the operation. */
              });
            }
          } catch {
            /* Telemetry must not break the operation. */
          }
        }
      };
    },
  };
}

export type TelemetryEmitter<Topics extends object = TelemetryTopics> =
  ReturnType<typeof createTelemetryEmitter<Topics>>;

export const telemetryEmitter = createTelemetryEmitter({
  requireCommunities: ["search"],
});
