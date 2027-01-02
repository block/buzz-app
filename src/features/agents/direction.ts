// Who directs each agent whose owner narrowed it (`Direction`), on this device
// only. It has one key per agent, whatever communities the agent is in, and is
// no part of the agent's record: a build that doesn't know the setting rewrites
// records without it, but never reads or writes this key. `agents.storage`
// leaves the key out, so no plugin reads or changes it there.
//
// Whatever is unsure leaves fewer who direct the agent, never more: a saved
// value that makes no sense leaves only its owner, and while a change is being
// saved only those both the old and the new value name. A read that fails says
// nothing about the value, so the last one known here stays.
import { directionOf, type Direction } from "./owner-attestation";
import type { AgentStore } from "./store";

export const DIRECTION_PREFIX = "buzz.agent.direction.v1:";
const keyOf = (pubkey: string) => `${DIRECTION_PREFIX}${pubkey}`;
const OWNER_ONLY: Direction = Object.freeze({ agents: Object.freeze([]) });

function parsed(text: string | null): Direction | undefined {
  if (text === null) return undefined;
  try {
    return directionOf(JSON.parse(text)) ?? OWNER_ONLY;
  } catch {
    return OWNER_ONLY;
  }
}

/** Who both `a` and `b` let direct the agent. */
const both = (a?: Direction, b?: Direction): Direction | undefined =>
  a && b
    ? { agents: a.agents.filter((key) => b.agents.includes(key)) }
    : a || b;
const same = (a?: Direction, b?: Direction) =>
  JSON.stringify(a) === JSON.stringify(b);

export function createDirections(store: AgentStore) {
  const saved = new Map<string, Direction>();
  /** What is being saved, until it is or its save fails. */
  const saving = new Map<string, Direction | undefined>();
  /** Reads started, and the latest one each agent's value came from. */
  let reads = 0;
  const readAt = new Map<string, number>();
  const keep = (pubkey: string, direction: Direction | undefined) => {
    if (direction) saved.set(pubkey, direction);
    else saved.delete(pubkey);
  };
  for (const key of store.keys())
    if (key.startsWith(DIRECTION_PREFIX))
      keep(key.slice(DIRECTION_PREFIX.length), parsed(store.get(key)));

  const of = (pubkey: string) =>
    saving.has(pubkey)
      ? both(saved.get(pubkey), saving.get(pubkey))
      : saved.get(pubkey);
  /** The value to go by when a read fails: the last one known here. Loading
   * skips a file it can't read, so with none loaded or read yet that is only
   * the owner. */
  const known = (pubkey: string) =>
    saved.has(pubkey) || readAt.has(pubkey) ? saved.get(pubkey) : OWNER_ONLY;
  /** Reads the agent's setting as saved now, which another program on this
   * computer may have changed; resolves with whether it changed here. */
  const read = async (pubkey: string, failed = () => known(pubkey)) => {
    const turn = ++reads;
    const before = of(pubkey);
    const direction = await store.read(keyOf(pubkey)).then(parsed, failed);
    if (turn < (readAt.get(pubkey) ?? 0)) return false;
    readAt.set(pubkey, turn);
    keep(pubkey, direction);
    return !same(before, of(pubkey));
  };
  return {
    of,
    read,
    /** The agents with a setting, whether or not they are still here. */
    pubkeys: () => [...saved.keys()],
    /** Whether `next` lets no one direct the agent who can't now. */
    narrows: (pubkey: string, next: Direction | undefined) =>
      same(both(of(pubkey), next), next),
    async save(pubkey: string, next: Direction | undefined) {
      saving.set(pubkey, next);
      let landed = false;
      try {
        await store.set(keyOf(pubkey), next ? JSON.stringify(next) : null);
        landed = true;
      } finally {
        // As the file has it: a save that failed may still have landed. If it
        // can't be read either, only those both values name.
        await read(pubkey, () => (landed ? next : both(known(pubkey), next)));
        saving.delete(pubkey);
      }
    },
    async remove(pubkey: string) {
      if (!saved.has(pubkey) && store.get(keyOf(pubkey)) === null) return;
      await store.set(keyOf(pubkey), null);
      saved.delete(pubkey);
    },
  };
}

/** Agent storage without these settings, as plugins get it. */
export function withoutDirections(store: AgentStore): AgentStore {
  const kept = (key: string) => !key.startsWith(DIRECTION_PREFIX);
  const check = (key: string) => {
    if (!kept(key))
      throw new Error("Who directs an agent is not in this storage");
  };
  return Object.freeze({
    ...store,
    keys: () => store.keys().filter(kept),
    get: (key) => (kept(key) ? store.get(key) : null),
    read: async (key) => (kept(key) ? store.read(key) : null),
    ...(store.readEntry && {
      readEntry: async (key) =>
        kept(key) ? ((await store.readEntry?.(key)) ?? null) : null,
    }),
    scan: async (prefix, options) => {
      const found = await store.scan(prefix, options);
      const shown = Object.entries(found).filter(([key]) => kept(key));
      return shown.length === Object.keys(found).length
        ? found
        : Object.fromEntries(shown);
    },
    set: async (key, ...rest) => {
      check(key);
      return store.set(key, ...rest);
    },
    add: async (key, value) => {
      check(key);
      return store.add(key, value);
    },
  } satisfies AgentStore);
}
