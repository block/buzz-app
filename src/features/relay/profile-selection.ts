import type { Profile } from "./contracts";
import type { ProfileQueries } from "./profile-directory";
/** Narrow external-store projection. The source may notify broadly; downstream
 * observers are notified only when one of their referenced profile values changes.
 * A replacement selection may start from its predecessor's snapshot, keeping
 * that identity while the selected values are unchanged. */
export function selectProfiles(
  queries: ProfileQueries,
  ids: readonly string[],
  {
    previous = new Map(),
    retain = true,
  }: {
    previous?: ReadonlyMap<string, Profile> | undefined;
    /** Broad, offscreen inventories can observe without protecting entries. */
    retain?: boolean;
  } = {},
) {
  if (!ids.length) {
    const empty = previous.size ? new Map<string, Profile>() : previous;
    return { snapshot: () => empty, subscribe: () => () => {} };
  }
  const uniqueIds = [...new Set(ids)];
  let snapshot = previous;
  let lastAll: ReadonlyMap<string, Profile> | undefined;
  const read = () => {
    const all = queries.snapshot();
    if (all === lastAll) return snapshot;
    lastAll = all;
    let changed = false;
    let count = 0;
    for (const id of uniqueIds) {
      const value = all.get(id);
      if (value !== undefined) count++;
      if (snapshot.get(id) !== value) changed = true;
    }
    if (!changed && count === snapshot.size) return snapshot;
    const next = new Map<string, Profile>();
    for (const id of uniqueIds) {
      const value = all.get(id);
      if (value) next.set(id, value);
    }
    snapshot = next;
    return snapshot;
  };
  return {
    snapshot: read,
    subscribe(listener: () => void) {
      return queries.subscribe(
        () => {
          const old = snapshot;
          read();
          if (snapshot !== old) listener();
        },
        retain ? ids : undefined,
      );
    },
  };
}
