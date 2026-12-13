import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { Contribution } from "../../plugins/contributions";
import { createRelaySession } from "./session";
import {
  newReadJournal,
  readJournal,
  type ReadJournal,
} from "./read-state-storage";
import { eventDto, type RelayEvent } from "./events";
import {
  createQuietAgentRegistry,
  type QuietAgentConversation,
  type QuietAgentConversations,
} from "./quiet-agents";
import {
  keypair,
  message,
  metadata,
  ownedProfile,
  profile,
  roster,
  flush,
} from "./testing";

const ORIGIN = "https://relay.example.com";
const owners: ReturnType<typeof createRelaySession>[] = [];
afterEach(() => {
  for (const owner of owners.splice(0)) owner.dispose();
  vi.restoreAllMocks();
});

/** Plugin-shaped lists, without the plugin runtime. */
function contributions() {
  let entries: Contribution<QuietAgentConversations>[] = [];
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };
  const source = {
    snapshot: () => entries,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    registry: createQuietAgentRegistry(source),
    /** A list a plugin can change; returns its controls. */
    add(
      pluginId: string,
      initial: QuietAgentConversation[],
      mentions: "quiet" | "count" = "quiet",
      hint?: string,
    ) {
      let list = initial;
      let mode = mentions;
      const own = new Set<() => void>();
      const entry = Object.freeze({
        id: "conversations",
        key: `${pluginId}/conversations`,
        pluginId,
        revision: "1",
        conversations: () => list,
        mentionsOfMe: () => mode,
        ...(hint ? { mentionRefusalHint: hint } : {}),
        subscribe(listener: () => void) {
          own.add(listener);
          return () => void own.delete(listener);
        },
      });
      entries = [...entries, entry];
      changed();
      const notify = () => {
        for (const listener of [...own]) listener();
      };
      return {
        set(next: QuietAgentConversation[]) {
          list = next;
          notify();
        },
        mentions(next: "quiet" | "count") {
          mode = next;
          notify();
        },
        remove() {
          entries = entries.filter((item) => item !== entry);
          changed();
        },
      };
    },
  };
}

function setup() {
  const viewer = keypair(),
    relay = keypair(),
    person = keypair(),
    agent = keypair(),
    stranger = keypair(),
    mine = keypair();
  const lists = contributions();
  let journal: ReadJournal | undefined = newReadJournal();
  let receive: (events: readonly RelayEvent[]) => void = () => {};
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope: ORIGIN,
      query: async () => [],
      media: () => undefined,
      readState: {
        decode: async () => [],
        sign: async () => {
          throw new Error("Not publishing in this test");
        },
        publish: async () => {},
      },
      subscribe(callbacks) {
        receive = callbacks.receive;
        return { update() {}, retry() {}, dispose() {} };
      },
    },
    {
      readStateFloor: () => 0,
      quietAgents: lists.registry,
      readStateStorage: {
        capture: async () => journal && readJournal(journal, viewer.pubkey),
        async update(change) {
          journal = readJournal(change(journal), viewer.pubkey);
          return journal;
        },
        close() {},
      },
      readPublisherLock: async (_signal, work) => work(),
    },
  );
  owners.push(owner);
  onTestFinished(() => lists.registry.dispose());
  const emit = (events: readonly RelayEvent[]) => receive(events);
  for (const id of ["room", "elsewhere"])
    emit([roster(relay, id, [viewer.pubkey]), metadata(relay, id, id)]);
  const unread = owner.session.unread;
  return {
    session: owner.session,
    unread,
    lists,
    emit,
    viewer,
    person,
    agent,
    stranger,
    mine,
    count: (channelId: string) =>
      unread.snapshot({ kind: "channel", channelId }).observedCount,
    attention: (channelId: string) =>
      unread.snapshot({ kind: "channel", channelId }).attentionCount,
    /** The viewer's own agent and a person and someone else's agent, known. */
    async profiles() {
      emit([
        profile(person, { name: "Pat" }),
        profile(agent, { name: "Builder", is_agent: true }),
        // As a relay read delivers it, so the directory checks its owner.
        eventDto(await ownedProfile(mine, viewer, "Mine")),
      ]);
      // The owner attestation verifies asynchronously.
      await vi.waitFor(() =>
        expect(owner.session.profiles.owner?.(mine.pubkey)).toBe(viewer.pubkey),
      );
      await flush();
    },
  };
}
const relayed = (
  h: ReturnType<typeof setup>,
  channelId: string,
  text: string,
  at: number,
  tags: string[][] = [],
) =>
  message(h.viewer, channelId, text, at, [
    ["relayed-from", h.mine.pubkey],
    ...tags,
  ]);

it("agents' messages are quiet only in a named conversation; people and unknown senders count", async () => {
  const h = setup();
  h.lists.add("example-ci", [{ channelId: "room" }]);
  await h.profiles();
  const sent = (channelId: string) => [
    message(h.person, channelId, "person", 11),
    message(h.agent, channelId, "agent", 12),
    message(h.stranger, channelId, "no profile", 13),
    relayed(h, channelId, "relayed for my agent", 14),
  ];
  const room = sent("room");
  const [, agentMessage] = room;
  h.emit([...room, ...sent("elsewhere")]);
  // The person and the unknown sender count; the agent's message doesn't,
  // and the viewer-signed relay never counted.
  expect(h.count("room")).toBe(2);
  expect(h.count("elsewhere")).toBe(3);
  expect(h.unread.attention("room", agentMessage?.id ?? "")).toMatchObject({
    status: "ineligible",
    unread: false,
  });
  expect(h.unread.activity("room").items).toEqual([]);
});

it("a thread covers its root and replies, not the rest of its channel", async () => {
  const h = setup();
  await h.profiles();
  const root = message(h.agent, "room", "agent root", 11);
  const reply = message(h.agent, "room", "agent reply", 12, [
    ["e", root.id, "", "reply"],
    ["p", h.viewer.pubkey],
  ]);
  const nested = message(h.agent, "room", "agent in a subthread", 13, [
    ["e", root.id, "", "root"],
    ["e", reply.id, "", "reply"],
    ["p", h.viewer.pubkey],
  ]);
  const other = message(h.agent, "room", "agent elsewhere", 14);
  h.lists.add("example-review", [{ channelId: "room", rootId: root.id }]);
  h.emit([root, reply, nested, other]);
  // Only the top-level post outside the thread counts.
  expect(h.count("room")).toBe(1);
  expect(h.attention("room")).toBe(0);
});

it("a conversation named after indexing quiets its agents, and leaving every list never un-quiets them", async () => {
  const h = setup();
  await h.profiles();
  h.emit([
    message(h.agent, "room", "agent", 11),
    message(h.person, "room", "person", 12),
  ]);
  expect(h.count("room")).toBe(2);
  const list = h.lists.add("example-ci", []);
  list.set([{ channelId: "room" }]);
  expect(h.count("room")).toBe(1);
  list.remove();
  expect(h.count("room")).toBe(1);
  // A later agent message counts again once nothing names the channel.
  h.emit([message(h.agent, "room", "after", 13)]);
  expect(h.count("room")).toBe(2);
});

it("an agent's profile arriving late quiets the messages it sent", async () => {
  const h = setup();
  h.lists.add("example-ci", [{ channelId: "room" }]);
  h.emit([message(h.agent, "room", "agent, not yet known", 11)]);
  // Unknown is a person until the profile says otherwise.
  expect(h.count("room")).toBe(1);
  h.emit([profile(h.agent, { name: "Builder", is_agent: true })]);
  await flush();
  expect(h.count("room")).toBe(0);
});

it("agent mentions stay quiet unless an overlapping list counts them, then count as the agent's", async () => {
  const h = setup();
  await h.profiles();
  const quietList = h.lists.add("example-ci", [{ channelId: "room" }]);
  const mention = message(h.agent, "room", "@you from an agent", 11, [
    ["p", h.viewer.pubkey],
  ]);
  const relay = relayed(h, "room", "@you relayed", 12, [
    ["p", h.viewer.pubkey],
  ]);
  h.emit([mention, relay]);
  expect(h.count("room")).toBe(0);
  expect(h.unread.attention("room", mention.id).mentioned).toBeUndefined();

  const countList = h.lists.add("example-review", [{ channelId: "room" }]);
  countList.mentions("count");
  expect(h.count("room")).toBe(2);
  expect(h.attention("room")).toBe(2);
  expect(h.unread.attention("room", relay.id)).toMatchObject({
    status: "eligible",
    category: "mention",
  });
  // The viewer signed the relay; Activity names the agent that wrote it.
  expect(
    h.unread
      .activity("room")
      .mentions?.map(({ messageId, authorId }) => [messageId, authorId]),
  ).toEqual([
    [relay.id, h.mine.pubkey],
    [mention.id, h.agent.pubkey],
  ]);
  await h.unread.markMessageRead("room", relay.id);
  expect(h.count("room")).toBe(1);

  countList.remove();
  quietList.mentions("quiet");
  expect(h.count("room")).toBe(0);
});

it("Mark unread still works on a quiet agent message, never on one between agents", async () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const h = setup();
  await h.profiles();
  h.lists.add("example-ci", [{ channelId: "room" }]);
  const quiet = message(h.agent, "room", "agent", 11);
  const coordination = message(h.agent, "room", "between agents", 12, [
    ["audience", "agents"],
  ]);
  h.emit([quiet, coordination]);
  expect(h.count("room")).toBe(0);
  await h.unread.markUnreadLocal({
    kind: "message",
    channelId: "room",
    messageId: quiet.id,
  });
  expect(h.count("room")).toBe(1);
  await expect(
    h.unread.markUnreadLocal({
      kind: "message",
      channelId: "room",
      messageId: coordination.id,
    }),
  ).rejects.toThrow("Messages between agents cannot be marked unread");
});

it("overlapping lists: count wins, the first quiet hint by key is kept, and a throwing list names nothing", () => {
  const lists = contributions();
  onTestFinished(() => lists.registry.dispose());
  lists.add("b-plugin", [{ channelId: "room" }], "quiet", "Hint B");
  lists.add(
    "a-plugin",
    [{ channelId: "room", rootId: "a".repeat(64) }],
    "quiet",
    "Hint A",
  );
  const view = lists.registry.view({ viewer: "v", communityOrigin: ORIGIN });
  expect(view.match("room")).toEqual({ mentions: "quiet", hint: "Hint B" });
  // The lower contribution key's hint wins, whichever list names it.
  expect(view.match("room", "a".repeat(64))).toEqual({
    mentions: "quiet",
    hint: "Hint A",
  });
  const counting = lists.add("c-plugin", [{ channelId: "room" }], "count");
  expect(view.match("room")?.mentions).toBe("count");
  counting.set([]);
  expect(view.match("room")?.mentions).toBe("quiet");
  const broken = lists.add("d-plugin", [{ channelId: "elsewhere" }]);
  broken.set(null as never);
  expect(view.match("elsewhere")).toBeUndefined();
  expect(view.names("room")).toBe(true);
});
