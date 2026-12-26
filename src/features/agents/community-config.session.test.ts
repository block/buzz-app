// Several agents' config channels attached over a real relay session: what the
// relay is asked at startup, when every agent attaches at once.
import { afterEach, expect, it, vi } from "vitest";
import { ReadError } from "../relay/errors";
import type { ReadFilter, RelayEvent } from "../relay/events";
import type { LiveCallbacks } from "../relay/live";
import { createRelaySession } from "../relay/session";
import { type Key, keypair, ownedProfile, signed } from "../relay/testing";
import type { RelayWriter } from "../relay/transport";
import { AgentConfigStore } from "./agent-config";
import { communityConfig, type ConfigAgent } from "./community-config";
import { memoryStorage } from "./test-fakes";
import { SyncedTeams } from "./team-config";

const owner = keypair();
const relay = keypair();

const matches = (filter: ReadFilter, event: RelayEvent) =>
  (!filter.kinds || filter.kinds.includes(event.kind)) &&
  (!filter.authors || filter.authors.includes(event.pubkey)) &&
  Object.entries(filter).every(
    ([key, values]) =>
      !key.startsWith("#") ||
      event.tags.some(
        ([name, value]) =>
          name === key.slice(1) && (values as string[]).includes(value ?? ""),
      ),
  );

const disposals: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.restoreAllMocks();
});

const channelId = (n: number) =>
  `40000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** The relay's records of a channel the owner made. */
const channel = (
  id: string,
  members: readonly string[],
  labels: readonly string[] = [],
  created_at = 10,
) => [
  signed(relay, {
    kind: 39000,
    content: "",
    created_at,
    tags: [
      ["d", id],
      ["name", "Agent config"],
      ["private"],
      ["hidden"],
      ["t", "system"],
      ...labels.map((label) => ["t", label]),
      ["P", owner.pubkey],
    ],
  }),
  signed(relay, {
    kind: 39001,
    content: "",
    created_at,
    tags: [
      ["d", id],
      ["p", owner.pubkey, "owner"],
    ],
  }),
  roster(id, members, created_at),
];
const roster = (id: string, members: readonly string[], created_at: number) =>
  signed(relay, {
    kind: 39002,
    content: "",
    created_at,
    tags: [
      ["d", id],
      ["t", "system"],
      ["p", owner.pubkey, "", "owner"],
      ...members.map((pubkey) => ["p", pubkey, "", "member"]),
    ],
  });
const tag = (event: RelayEvent, name: string) =>
  event.tags.find(([key]) => key === name)?.[1] ?? "";

/** A relay holding a config channel, with its agent in it, and an owned
 * profile for each of `keys`. */
async function setup(keys: readonly Key[]) {
  const pubkeys = keys.map(({ pubkey }) => pubkey);
  const records: RelayEvent[] = [
    ...keys.flatMap(({ pubkey }, n) =>
      channel(channelId(n), [pubkey], ["agent-config", pubkey]),
    ),
    ...(await Promise.all(keys.map((key) => ownedProfile(key, owner)))),
  ];
  const requests: (readonly ReadFilter[])[] = [];
  const added: string[] = [];
  /** Runs before the relay answers a read; may hold or fail it. */
  const script: { answer?: (filters: readonly ReadFilter[]) => unknown } = {};
  const writer = (publish: (event: RelayEvent) => void): RelayWriter => ({
    sign: async (template) => signed(owner, template),
    publish: async (event) => publish(event),
  });
  let live!: LiveCallbacks;
  const owned = createRelaySession({
    viewer: owner.pubkey,
    relayAuthor: relay.pubkey,
    scope: "https://one.example",
    channelIdentity: true,
    media: () => undefined,
    async query(filters) {
      requests.push(filters);
      await script.answer?.(filters);
      return filters.flatMap((filter) =>
        records
          .filter((event) => matches(filter, event))
          .slice(0, filter.limit ?? records.length),
      );
    },
    configArtifacts: writer((event) => records.push(event)),
    memberAdministration: writer((event) => {
      const id = tag(event, "h");
      const pubkey = tag(event, "p");
      added.push(pubkey);
      const at = records.findIndex(
        (record) => record.kind === 39002 && tag(record, "d") === id,
      );
      records[at] = roster(id, [pubkey], 11);
    }),
    subscribe(callbacks) {
      live = callbacks;
      callbacks.state({ status: "connected", routes: [] });
      return { update() {}, retry() {}, dispose() {} };
    },
  });
  disposals.push(() => owned.dispose());
  const controller = new AbortController();
  disposals.push(() => controller.abort());
  const configs = await communityConfig(
    {
      session: owned.session,
      owner: owner.pubkey,
      community: "c",
      store: new AgentConfigStore(memoryStorage()),
      teams: new SyncedTeams(memoryStorage()),
      info: async () => ({
        supported_extensions: ["nip-cl", "nip-ar"],
        artifacts: { version: 1, revision_kind: 45010 },
      }),
      changed() {},
      historyChanged() {},
    },
    controller.signal,
  );
  if (!configs) throw new Error("Config sync unavailable");
  disposals.push(() => configs.dispose());
  const agents = pubkeys.map(
    (pubkey): ConfigAgent => ({
      pubkey,
      name: "Echo",
      type: "example/echo",
      config: { instructions: "local text" },
    }),
  );
  return {
    records,
    requests,
    added,
    script,
    configs,
    agents,
    pubkeys,
    live,
    reconnect() {
      live.state({ status: "retrying", routes: [] });
      live.state({ status: "connected", routes: [] });
    },
    /** Resolves once every attach begun so far has finished. */
    settled: () =>
      Promise.all(
        pubkeys.map((pubkey) => configs.exclusive(pubkey, async () => {})),
      ),
    /** Lookups of every agent's channel at once. */
    shared: () => requests.filter(isShared).length,
    /** The agents whose own channel or profile a read asked for alone. */
    alone: () => [...new Set(requests.flatMap(askedAlone))],
    modes: () =>
      pubkeys.map((pubkey) => configs.binding(pubkey)?.instructions?.mode),
  };
}
const isShared = ([filter]: readonly ReadFilter[]) =>
  filter?.["#t"]?.join() === "agent-config";
const askedAlone = ([filter]: readonly ReadFilter[]) => {
  const [label = ""] = filter?.["#t"] ?? [];
  if (/^[0-9a-f]{64}$/.test(label)) return [label];
  return filter?.kinds?.includes(0) && filter.authors?.length === 1
    ? filter.authors
    : [];
};
const keys = (count: number) => Array.from({ length: count }, keypair);
const synced = (count: number) => Array(count).fill("synced");
const quiet = () => vi.spyOn(console, "warn").mockImplementation(() => {});

it("attaches agents with one shared lookup, adding only an owned agent its roster lacks", async () => {
  const agents = keys(4);
  const f = await setup(agents);
  const [, , outsider = "", unproven = ""] = f.pubkeys;
  f.records.splice(8, 1, roster(channelId(2), [], 10));
  // Its profile now names another owner.
  const profile = f.records.findIndex(
    (event) => event.kind === 0 && event.pubkey === unproven,
  );
  f.records[profile] = await ownedProfile(agents[3] as Key, keypair());
  quiet();
  await f.configs.attach(f.agents);
  expect(f.shared()).toBe(1);
  expect(f.alone().sort()).toEqual([outsider, unproven].sort());
  expect(f.added).toEqual([outsider]);
  expect(f.modes()).toEqual([...synced(3), undefined]);
});

it("retries a failing lookup together, then waits for the next connection", async () => {
  const f = await setup(keys(6));
  f.script.answer = (filters) => {
    if (isShared(filters))
      throw new ReadError("unavailable", "Relay unavailable", 503);
  };
  quiet();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const attached = f.configs.attach(f.agents);
    await vi.advanceTimersByTimeAsync(10_000);
    await attached;
  } finally {
    vi.useRealTimers();
  }
  expect(f.shared()).toBe(4);
  expect(f.modes()).toEqual(Array(6).fill(undefined));
  delete f.script.answer;
  f.reconnect();
  await f.settled();
  expect(f.modes()).toEqual(synced(6));
  expect(f.shared()).toBe(5);
  expect(f.alone()).toEqual([]);
});

it("keeps the lookup shared when startup interrupts it", async () => {
  const f = await setup(keys(6));
  // The session knows a channel the owner is in.
  const other = channelId(99);
  const known = channel(other, []);
  f.live.receive(known);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.script.answer = (filters) => (isShared(filters) ? held : undefined);
  const attached = f.configs.attach(f.agents);
  await vi.waitFor(() => expect(f.shared()).toBe(1));
  // The connection opens again, and the owner loses that channel.
  f.reconnect();
  f.live.receive([
    signed(relay, {
      kind: 39002,
      content: "",
      created_at: 20,
      tags: [
        ["d", other],
        ["t", "system"],
      ],
    }),
  ]);
  release();
  await attached;
  await f.settled();
  expect(f.modes()).toEqual(synced(6));
  // The first, its retry, and the new connection's.
  expect(f.shared()).toBe(3);
  // Their settings schema arrives later.
  await f.configs.attach(
    f.agents.map((agent) => ({ ...agent, schema: { model: "string" } })),
  );
  expect(f.shared()).toBe(4);
  expect(f.alone()).toEqual([]);
});

it("looks agents up a few at a time when one page can't hold every channel", async () => {
  const f = await setup(keys(9));
  for (let n = 100; n < 191; n++)
    f.records.push(...channel(channelId(n), [], ["agent-config"]));
  let active = 0;
  let most = 0;
  f.script.answer = async (filters) => {
    if (!askedAlone(filters).length) return;
    most = Math.max(most, ++active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active--;
  };
  quiet();
  await f.configs.attach(f.agents);
  expect(most).toBe(4);
  expect(f.modes()).toEqual(synced(9));
});
