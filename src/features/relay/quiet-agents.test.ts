import { afterEach, assert, expect, it, onTestFinished, vi } from "vitest";
import type { Contribution } from "../../plugins/contributions";
import type { LiveCallbacks } from "./live";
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
  signed,
} from "./testing";
import {
  conversationRow,
  threadRow,
  totals,
  firstPage,
  memoryStorage,
  applied,
} from "./activity-relay-fixture";
import { SOLO_LABEL } from "../solo/labels";
import { rowUnread } from "./unread";
import {
  observeCommunityUnread,
  type CommunityUnread,
} from "../notifications/community-unread";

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

function setup(
  options: {
    /** The relay's activity read, which Recent alone holds. */
    activity?: (channelIds: readonly string[]) => Promise<RelayEvent[]>;
    /** Messages a read by id finds, as a background lookup asks. */
    stored?: readonly RelayEvent[];
    /** Events a repair `#h` query returns, for testing capped or held repairs. */
    repair?: () => readonly RelayEvent[] | Promise<readonly RelayEvent[]>;
    /** Enable relay Activity mode so local tags auto-follow threads. */
    relayPage?: ReturnType<typeof firstPage>;
    /** Custom handler for `/buzz/v1` GET reads, for scripting reads across drops. */
    relayRead?: (path: string) => Promise<Response>;
    /** Custom handler for `/buzz/v1` POST writes, for scripting echoed rows. */
    relayWrite?: (body: unknown) => Promise<Response>;
  } = {},
) {
  const viewer = keypair(),
    relay = keypair(),
    person = keypair(),
    agent = keypair(),
    stranger = keypair(),
    mine = keypair();
  const lists = contributions();
  let journal: ReadJournal | undefined = newReadJournal();
  let liveCallbacks: LiveCallbacks | undefined;
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope: ORIGIN,
      query: async (filters) => {
        if (options.repair && filters.some((filter) => "#h" in filter))
          return [...(await options.repair())];
        return (options.stored ?? []).filter((event) =>
          filters.some(
            (filter) =>
              filter.ids?.includes(event.id) ||
              (!filter.ids && filter.kinds?.includes(event.kind)),
          ),
        );
      },
      media: () => undefined,
      ...(options.relayPage || options.relayRead
        ? {
            activityApi: {
              request: async (path: string, body?: unknown) =>
                body
                  ? options.relayWrite
                    ? options.relayWrite(body)
                    : Response.json(
                        applied(
                          (body as { intents: unknown[] }).intents.length,
                        ),
                      )
                  : options.relayRead
                    ? options.relayRead(path)
                    : Response.json(options.relayPage),
            },
          }
        : {}),
      ...(options.activity ? { channelActivity: options.activity } : {}),
      readState: {
        decode: async () => [],
        sign: async () => {
          throw new Error("Not publishing in this test");
        },
        publish: async () => {},
      },
      subscribe(callbacks) {
        liveCallbacks = callbacks;
        callbacks.state({ status: "connected", routes: [] });
        return { update() {}, retry() {}, dispose() {} };
      },
    },
    {
      readStateFloor: () => 0,
      ...(options.relayPage || options.relayRead
        ? {
            activityMode: "on" as const,
            activityStorage: memoryStorage(undefined, {
              v: 1,
              carried: true,
              mutesMoved: true,
            }),
          }
        : {}),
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
  const emit: LiveCallbacks["receive"] = (...args) =>
    liveCallbacks?.receive(...args);
  for (const id of ["room", "elsewhere"])
    emit([
      roster(relay, id, [viewer.pubkey]),
      metadata(relay, id, id, 1_700_000_000, [["t", "stream"]]),
    ]);
  const unread = owner.session.unread;
  return {
    session: owner.session,
    unread,
    lists,
    emit,
    live: {
      state: (snapshot: Parameters<LiveCallbacks["state"]>[0]) =>
        liveCallbacks?.state(snapshot),
      established: (
        ...args: Parameters<NonNullable<LiveCallbacks["established"]>>
      ) => liveCallbacks?.established?.(...args),
    },
    relay,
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
  // Marks only its parent: its thread is the root its ancestry resolves to.
  const deeper = message(h.agent, "room", "agent deeper down", 15, [
    ["e", nested.id, "", "reply"],
    ["p", h.viewer.pubkey],
  ]);
  const other = message(h.agent, "room", "agent elsewhere", 14);
  h.lists.add("example-review", [{ channelId: "room", rootId: root.id }]);
  h.emit([root, reply, nested, deeper, other]);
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
  const said = message(h.person, "room", "person", 10);
  const agentSaid = message(h.agent, "room", "agent, not yet known", 11);
  h.emit([said, agentSaid]);
  await h.unread.markMessageRead("room", said.id);
  // Unknown is a person until the profile says otherwise.
  expect(h.count("room")).toBe(1);
  h.emit([profile(h.agent, { name: "Builder", is_agent: true })]);
  await flush();
  expect(h.count("room")).toBe(0);
});

it("a relayed agent message is the agent's only in a quiet conversation", async () => {
  const h = setup();
  await h.profiles();
  const teammate = keypair();
  const theirs = keypair();
  h.emit([
    profile(teammate, { name: "Sam" }),
    eventDto(await ownedProfile(theirs, teammate, "Theirs")),
  ]);
  await vi.waitFor(() =>
    expect(h.session.profiles.owner?.(theirs.pubkey)).toBe(teammate.pubkey),
  );
  h.lists.add("example-ci", [{ channelId: "room" }], "count");
  const sent = (channelId: string, at: number) => [
    message(teammate, channelId, "relayed by a teammate", at, [
      ["relayed-from", theirs.pubkey],
    ]),
    relayed(h, channelId, "@you relayed by me", at + 1, [
      ["p", h.viewer.pubkey],
    ]),
  ];
  h.emit([...sent("room", 11), ...sent("elsewhere", 21)]);
  // Elsewhere the teammate's relay is the teammate's message, and the
  // viewer's own relay stays the viewer's: it never counts.
  expect(h.count("elsewhere")).toBe(1);
  expect(h.unread.activity("elsewhere").mentions ?? []).toEqual([]);
  // In the quiet conversation the teammate's relay is their agent's, and the
  // viewer's relayed mention counts as the viewer's agent's.
  expect(h.count("room")).toBe(1);
  expect(
    h.unread.activity("room").mentions?.map(({ authorId }) => authorId),
  ).toEqual([h.mine.pubkey]);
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

it("reclassifying a tagging agent as quiet drops its automatic thread follow", async () => {
  const h = setup({ relayPage: firstPage([], { totals: totals() }) });
  await vi.waitFor(() =>
    expect(h.session.relayActivity?.snapshot().status).toBe("ready"),
  );
  const root = message(h.person, "room", "thread root", 10);
  const tag = message(h.agent, "room", "@you from an agent", 11, [
    ["e", root.id, "", "root"],
    ["e", root.id, "", "reply"],
    ["p", h.viewer.pubkey],
  ]);
  const later = message(h.person, "room", "untagged follow-up", 12, [
    ["e", root.id, "", "root"],
    ["e", root.id, "", "reply"],
  ]);
  const list = h.lists.add("example-ci", [{ channelId: "room" }]);
  h.emit([root, tag, later]);
  // Before the agent's profile loads, its tag follows the thread.
  expect(h.unread.following("room", root.id)).toBe(true);
  // Once the profile loads and marks the agent quiet, the follow turns off.
  await h.profiles();
  expect(h.unread.following("room", root.id)).toBe(false);
  // Turning mentions to count restores the follow, then quiet drops it again.
  list.mentions("count");
  expect(h.unread.following("room", root.id)).toBe(true);
  list.mentions("quiet");
  expect(h.unread.following("room", root.id)).toBe(false);
});

it("the host ignores a listed DM: an agent's messages there count as usual", async () => {
  const h = setup();
  await h.profiles();
  h.emit([
    roster(h.relay, "dm", [h.viewer.pubkey, h.agent.pubkey]),
    metadata(h.relay, "dm", "DM", 1_700_000_000, [["t", "dm"]]),
  ]);
  h.lists.add("example-ci", [{ channelId: "dm" }, { channelId: "room" }]);
  const lastActivity = (channelId: string) =>
    h.session.channels.list().channels.find((item) => item.id === channelId)
      ?.lastActivityAt;
  // A DM tags its recipient.
  const inDm = message(h.agent, "dm", "for you", 11, [["p", h.viewer.pubkey]]);
  const inRoom = message(h.agent, "room", "status", 12);
  h.emit([inDm, inRoom]);
  expect(h.count("dm")).toBe(1);
  expect(h.count("room")).toBe(0);
  const activity = h.unread.inbox().items.map((item) => item.channelId);
  expect(activity).toContain("dm");
  expect(activity).not.toContain("room");
  // What alerts and recency ask.
  expect(
    h.session.quietAgentIncoming({
      channelId: "dm",
      messageId: inDm.id,
      createdAt: 11,
      authorId: h.agent.pubkey,
      previewContent: inDm.content,
    }),
  ).toBe(false);
  expect(h.session.quietAgentEvent(inDm)).toBe(false);
  expect(lastActivity("dm")).toBe(11);
  // What the mention refusal asks: an agent may mention its owner in a DM.
  expect(h.session.quietAgentMatch("dm")).toBeUndefined();
  expect(h.session.quietAgentMatch("room")).toEqual({ mentions: "quiet" });
  // Still a DM once it leaves the channel list.
  h.emit([roster(h.relay, "dm", [h.agent.pubkey], 1_700_000_001)]);
  await vi.waitFor(() => expect(lastActivity("dm")).toBeUndefined());
  expect(h.session.quietAgentMatch("dm")).toBeUndefined();
  expect(h.session.quietAgentEvent(inDm)).toBe(false);
});

it("a listed channel stays unquiet until its metadata rules out a DM", async () => {
  const h = setup();
  await h.profiles();
  h.lists.add("example-ci", [{ channelId: "dm" }, { channelId: "board" }]);
  // Membership first; each channel's type arrives later.
  h.emit([
    roster(h.relay, "dm", [h.viewer.pubkey, h.agent.pubkey]),
    roster(h.relay, "board", [h.viewer.pubkey, h.agent.pubkey]),
    // Metadata that names no type settles nothing, as when a read omits it.
    metadata(h.relay, "dm", "DM", 1_699_999_000),
  ]);
  await flush();
  // The refusal asks before any message: an agent may still mention its owner.
  expect(h.session.quietAgentMatch("dm")).toBeUndefined();
  const inDm = message(h.agent, "dm", "status", 11);
  const onBoard = message(h.agent, "board", "status", 12);
  h.emit([inDm, onBoard]);
  expect(h.count("dm")).toBe(1);
  expect(h.count("board")).toBe(1);
  h.emit([
    metadata(h.relay, "dm", "DM", 1_700_000_000, [["t", "dm"]]),
    metadata(h.relay, "board", "Board", 1_700_000_000, [["t", "stream"]]),
  ]);
  await flush();
  expect(h.count("dm")).toBe(1);
  expect(h.session.quietAgentEvent(inDm)).toBe(false);
  expect(h.session.quietAgentMatch("dm")).toBeUndefined();
  expect(
    h.session.channels.list().channels.find((item) => item.id === "dm")
      ?.lastActivityAt,
  ).toBe(11);
  // A stream is quiet once known, retained messages included.
  expect(h.count("board")).toBe(0);
  expect(h.session.quietAgentMatch("board")).toEqual({ mentions: "quiet" });
});

it("a counted mention keeps counting when its list goes, and a quiet one stays quiet", async () => {
  const h = setup();
  await h.profiles();
  const counting = h.lists.add(
    "example-review",
    [{ channelId: "room" }],
    "count",
  );
  const quiet = h.lists.add("example-ci", [{ channelId: "elsewhere" }]);
  const tagged = (channelId: string, at: number) =>
    message(h.agent, channelId, "@you", at, [["p", h.viewer.pubkey]]);
  h.emit([tagged("room", 11), tagged("elsewhere", 12)]);
  expect(h.count("room")).toBe(1);
  expect(h.count("elsewhere")).toBe(0);
  counting.remove();
  quiet.remove();
  expect(h.count("room")).toBe(1);
  expect(h.count("elsewhere")).toBe(0);
});

it("a list change reaches a cached count after the index went stale", async () => {
  const h = setup();
  await h.profiles();
  h.emit([message(h.agent, "room", "agent", 11)]);
  const target = { kind: "channel", channelId: "room" } as const;
  const stop = h.unread.subscribe(target, () => {});
  onTestFinished(stop);
  expect(h.count("room")).toBe(1);
  // An edit elsewhere invalidates the whole index without reaching Recent,
  // which then reads the index first when the list names "room".
  const original = message(h.person, "elsewhere", "theirs", 12);
  h.emit([original]);
  expect(h.count("elsewhere")).toBe(1);
  h.emit([
    signed(h.person, {
      kind: 40003,
      created_at: 13,
      content: "edited",
      tags: [
        ["h", "elsewhere"],
        ["e", original.id],
      ],
    }),
  ]);
  h.lists.add("example-ci", [{ channelId: "room" }]);
  expect(h.count("room")).toBe(0);
});

it("a mention keeps the setting last in effect when its list goes after the index went stale", async () => {
  const h = setup();
  await h.profiles();
  const list = h.lists.add("example-ci", [{ channelId: "room" }]);
  // A newer post of the viewer's own first, so Recent's scan never reads the
  // mention.
  h.emit([message(h.viewer, "room", "mine", 15)]);
  h.emit([message(h.agent, "room", "@you", 11, [["p", h.viewer.pubkey]])]);
  expect(h.count("room")).toBe(0);
  const original = message(h.person, "elsewhere", "theirs", 12);
  h.emit([original]);
  // An edit elsewhere leaves the index stale for the list change.
  h.emit([
    signed(h.person, {
      kind: 40003,
      created_at: 13,
      content: "edited",
      tags: [
        ["h", "elsewhere"],
        ["e", original.id],
      ],
    }),
  ]);
  list.mentions("count");
  expect(h.count("room")).toBe(1);
  // Back to quiet with the index stale again, and gone before anything reads.
  h.emit([
    signed(h.person, {
      kind: 40003,
      created_at: 14,
      content: "edited again",
      tags: [
        ["h", "elsewhere"],
        ["e", original.id],
      ],
    }),
  ]);
  list.mentions("quiet");
  list.remove();
  expect(h.count("room")).toBe(0);
});

it("a quiet post cannot bring back a read thread or Solo chat in Activity", async () => {
  const rows: Record<string, unknown>[] = [];
  const h = setup({
    relayPage: firstPage(rows, { totals: totals({ solo: 1, thread: 1 }) }),
  });
  const root = message(h.viewer, "room", "question", 10);
  const tags = [["e", root.id, "", "reply"]];
  const reply = message(h.person, "room", "answer", 11, tags);
  const chat = message(h.person, "solo", "result", 12);
  const quiet = message(h.agent, "room", "status", 13, tags);
  const update = message(h.agent, "solo", "status", 14, [
    ["e", chat.id, "", "reply"],
    ["broadcast", "1"],
  ]);
  rows.push(
    threadRow(root.id, "room", { preview: quiet.id }),
    conversationRow("solo", { kind: "solo", preview: update.id }),
  );
  await h.profiles();
  h.emit([
    roster(h.relay, "solo", [h.viewer.pubkey, h.agent.pubkey]),
    metadata(h.relay, "solo", "Solo", 1_700_000_000, [
      ["t", "stream"],
      ["t", SOLO_LABEL],
    ]),
  ]);
  const list = h.lists.add(
    "example-ci",
    [{ channelId: "room", rootId: root.id }, { channelId: "solo" }],
    "count",
  );
  await h.unread.ensure();
  h.emit([root, reply, chat]);
  const unread = () =>
    h.unread.inbox().items.filter((item) => item.unreadCount);
  expect(unread()).toHaveLength(2);
  await h.unread.markMessageRead("room", reply.id);
  await h.unread.markMessageRead("solo", chat.id);
  await flush();
  // Neither preview has been retained yet. Policy alone must refresh
  // subscribers, even though the same local items and relay rows remain.
  const seen: number[] = [];
  onTestFinished(h.unread.subscribeInbox(() => seen.push(unread().length)));
  expect(unread()).toEqual([]);
  list.set([]);
  expect(seen.at(-1)).toBe(2);
  list.set([
    { channelId: "room", rootId: root.id },
    // Until the broadcast loads, its preview ID cannot identify the thread.
    { channelId: "solo", rootId: chat.id },
  ]);
  expect(seen.at(-1)).toBe(0);
  seen.length = 0;
  h.emit([quiet, update]);
  await flush();
  expect(
    Array.from(h.session.relayActivity?.snapshot().rows.values() ?? []).filter(
      (row) => row.unread,
    ),
  ).toHaveLength(2);
  expect(h.unread.inbox().items).toHaveLength(2);
  expect(seen.at(-1)).toBe(0);
  expect(unread()).toEqual([]);
  list.remove();
  expect(unread()).toEqual([]);
  const mentions = h.lists.add(
    "mentions",
    [{ channelId: "room" }, { channelId: "solo" }],
    "count",
  );
  // A scheduled post replaces the quiet preview without reading the row.
  const scheduled = (at: number) => {
    for (const [key, channelId, extra] of [
      ["solo:solo", "solo", []],
      [`thread:${root.id}`, "room", tags],
    ] as const) {
      const post = message(h.viewer, channelId, "scheduled", at, [...extra]);
      h.emit([post], { phase: "live", channelId });
      expect(h.session.relayActivity?.snapshot().rows.get(key)).toMatchObject({
        preview: { id: post.id },
        unread: true,
      });
    }
    expect(unread()).toEqual([]);
  };
  scheduled(15);
  // Removal must not revive the rows, nor may a later scheduled post.
  mentions.set([]);
  expect(unread()).toEqual([]);
  scheduled(16);
  mentions.set([{ channelId: "room" }]);
  h.emit([
    message(h.agent, "room", "please review", 17, [
      ...tags,
      ["p", h.viewer.pubkey],
    ]),
  ]);
  expect(unread().map((item) => item.preview)).toEqual(["please review"]);
});

it("a thread and a Solo chat marked unread elsewhere show in Activity when your own message is newest", async () => {
  const rows: Record<string, unknown>[] = [];
  const h = setup({
    relayPage: firstPage(rows, { totals: totals({ solo: 1, thread: 1 }) }),
  });
  const root = message(h.viewer, "room", "question", 10);
  const tags = [["e", root.id, "", "reply"]];
  const reply = message(h.person, "room", "answer", 11, tags);
  const chat = message(h.person, "solo", "result", 12);
  const thanks = message(h.viewer, "room", "thanks", 13, tags);
  const done = message(h.viewer, "solo", "done", 14);
  const own = (event: RelayEvent) => ({
    id: event.id,
    pubkey: event.pubkey,
    created_at: event.created_at,
  });
  rows.push(
    { ...threadRow(root.id, "room"), preview: own(thanks) },
    { ...conversationRow("solo", { kind: "solo" }), preview: own(done) },
  );
  h.emit([
    roster(h.relay, "solo", [h.viewer.pubkey]),
    metadata(h.relay, "solo", "Solo", 1_700_000_000, [
      ["t", "stream"],
      ["t", SOLO_LABEL],
    ]),
  ]);
  await h.unread.ensure();
  // Quiet posts a plugin no longer lists, in other threads.
  await h.profiles();
  const list = h.lists.add("example-ci", [
    { channelId: "room" },
    { channelId: "solo" },
  ]);
  const other = message(h.person, "room", "other", 5);
  h.emit([
    other,
    message(h.agent, "room", "status", 6, [["e", other.id, "", "reply"]]),
    message(h.agent, "solo", "status", 13, [["e", chat.id, "", "reply"]]),
  ]);
  h.emit([root, reply, chat, thanks, done]);
  list.remove();
  await h.unread.markMessageRead("room", reply.id);
  await h.unread.markMessageRead("solo", chat.id);
  await flush();
  const unread = () =>
    h.unread.inbox().items.filter((item) => item.unreadCount);
  expect(
    unread()
      .map((item) => item.channelId)
      .sort(),
  ).toEqual(["room", "solo"]);
});

it("a quiet thread marked unread from a message elsewhere shows in Activity", async () => {
  const rows: Record<string, unknown>[] = [];
  const h = setup({
    relayPage: firstPage(rows, { totals: totals({ thread: 1 }) }),
  });
  const root = message(h.viewer, "room", "question", 10);
  const tags = [["e", root.id, "", "reply"]];
  const reply = message(h.person, "room", "answer", 11, tags);
  const quiet = message(h.agent, "room", "status", 12, tags);
  rows.push({
    ...threadRow(root.id, "room", { preview: quiet.id }),
    unread_from: reply.id,
  });
  await h.profiles();
  h.lists.add("example-ci", [{ channelId: "room", rootId: root.id }]);
  await h.unread.ensure();
  h.emit([root, reply, quiet]);
  await h.unread.markMessageRead("room", reply.id);
  await flush();
  expect(
    h.unread.inbox().items.filter((item) => item.unreadCount),
  ).toHaveLength(1);
  // Marked-unread rows (#6178) also stay unread on thread rows and the badge
  // even when live-established and locally clean.
  h.live.established(["room"]);
  let badge: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
      badge = state;
    }),
  );
  expect(
    (h.unread.snapshot({ kind: "thread", channelId: "room", rootId: root.id })
      .row?.observedCount ?? 0) > 0,
  ).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 1 });
});

it("with relay unread on, quiet agent posts keep sidebar rows, threads and the badge read", async () => {
  const rows: Record<string, unknown>[] = [];
  const h = setup({
    relayPage: firstPage(rows, {
      totals: totals({ channel: 1, solo: 1, thread: 1 }),
    }),
  });
  const root = message(h.viewer, "room", "question", 10);
  const replyTags = [["e", root.id, "", "reply"]];
  const seed = message(h.person, "room", "earlier", 9);
  const quietChannel = message(h.mine, "room", "channel update", 11);
  const quietSolo = message(h.mine, "solo", "solo update", 12);
  const quietReply = message(h.mine, "room", "thread update", 13, replyTags);
  rows.push(
    conversationRow("room", { preview: quietChannel.id }),
    conversationRow("solo", { kind: "solo", preview: quietSolo.id }),
    threadRow(root.id, "room", { preview: quietReply.id }),
  );
  await h.profiles();
  h.emit([
    roster(h.relay, "solo", [h.viewer.pubkey, h.mine.pubkey]),
    metadata(h.relay, "solo", "Solo", 1_700_000_000, [
      ["t", "stream"],
      ["t", SOLO_LABEL],
    ]),
  ]);
  const list = h.lists.add("example-ci", []);
  await h.unread.ensure();
  h.emit([seed, root]);
  await h.unread.markMessageRead("room", seed.id);
  await flush();

  let badge: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
      badge = state;
    }),
  );
  const channelBold = (channelId: string) =>
    rowUnread(h.unread.snapshot({ kind: "channel", channelId }), false, false);
  const threadBold = () =>
    (h.unread.snapshot({ kind: "thread", channelId: "room", rootId: root.id })
      .row?.observedCount ?? 0) > 0;

  const roomEvents: boolean[] = [];
  const threadEvents: boolean[] = [];
  onTestFinished(
    h.unread.subscribe({ kind: "channel", channelId: "room" }, () =>
      roomEvents.push(channelBold("room")),
    ),
  );
  onTestFinished(
    h.unread.subscribe(
      { kind: "thread", channelId: "room", rootId: root.id },
      () => threadEvents.push(threadBold()),
    ),
  );
  // Before previews load, rows stay unread even when listed.
  list.set([{ channelId: "room" }, { channelId: "solo" }]);
  expect(channelBold("room")).toBe(true);
  expect(channelBold("solo")).toBe(true);
  expect(threadBold()).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 2 });

  // Unlisted agent posts arrive unread; naming the chats before channel live
  // coverage establishes still leaves rows unread.
  list.set([]);
  h.emit([quietChannel, quietSolo, quietReply]);
  await flush();
  expect(channelBold("room")).toBe(true);
  expect(channelBold("solo")).toBe(true);
  expect(threadBold()).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 2 });

  list.set([{ channelId: "room" }, { channelId: "solo" }]);
  expect(channelBold("room")).toBe(true);
  expect(channelBold("solo")).toBe(true);
  expect(threadBold()).toBe(true);

  // Establishing channel live coverage refreshes channel, thread and badge
  // subscribers without a relay row change.
  h.live.established(["room", "solo"]);
  expect(roomEvents.at(-1)).toBe(false);
  expect(threadEvents.at(-1)).toBe(false);
  expect(channelBold("room")).toBe(false);
  expect(channelBold("solo")).toBe(false);
  expect(threadBold()).toBe(false);
  expect(badge).toEqual({ unread: false, attention: 0 });
  expect(h.unread.inbox().items.filter((item) => item.unreadCount)).toEqual([]);

  // Dropping one channel's live route unquiets it and non-continuous
  // re-establishment keeps it unread until a fresh repair completes.
  h.live.state({
    status: "connected",
    routes: [
      {
        id: "room",
        channelId: "room",
        status: "error",
        replay: "unknown",
        error: "drop",
      },
    ],
  });
  expect(channelBold("room")).toBe(true);
  expect(channelBold("solo")).toBe(false);
  expect(badge).toEqual({ unread: true, attention: 1 });
  h.live.state({
    status: "connected",
    routes: [
      { id: "room", channelId: "room", status: "live", replay: "unknown" },
    ],
  });
  h.live.established(["room"]);
  expect(channelBold("room")).toBe(true);
  await h.unread.refresh();
  expect(channelBold("room")).toBe(false);
  expect(badge).toEqual({ unread: false, attention: 0 });

  // A device-local message mark still makes the sidebar row and badge unread
  // without any relay row change.
  await h.unread.markUnreadLocal({
    kind: "message",
    channelId: "room",
    messageId: seed.id,
  });
  expect(channelBold("room")).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 0 });
  await h.unread.clearUnreadLocal({
    kind: "message",
    channelId: "room",
    messageId: seed.id,
  });
  expect(channelBold("room")).toBe(false);
  expect(badge).toEqual({ unread: false, attention: 0 });

  // An agent mention counts in both sidebar and badge when the plugin says "count".
  list.mentions("count");
  const mention = message(h.mine, "room", "please check", 14, [
    ["p", h.viewer.pubkey],
  ]);
  h.emit([mention], { phase: "live", channelId: "room" });
  expect(channelBold("room")).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 0 });
});

it("with relay unread on, a person posting before an agent keeps sidebar rows, threads and the badge unread", async () => {
  const rows: Record<string, unknown>[] = [];
  const h = setup({
    relayPage: firstPage(rows, {
      totals: totals({ channel: 1, solo: 1, thread: 1 }),
    }),
  });
  const root = message(h.viewer, "room", "question", 10);
  const replyTags = [["e", root.id, "", "reply"]];
  const personChannel = message(h.person, "room", "human post", 11);
  const agentChannel = message(h.mine, "room", "agent follow-up", 12);
  const personSolo = message(h.person, "solo", "human solo", 13);
  const agentSolo = message(h.mine, "solo", "agent solo", 14);
  const personReply = message(h.person, "room", "human reply", 15, replyTags);
  const agentReply = message(h.mine, "room", "agent reply", 16, replyTags);
  rows.push(
    conversationRow("room", { preview: agentChannel.id }),
    conversationRow("solo", { kind: "solo", preview: agentSolo.id }),
    threadRow(root.id, "room", { preview: agentReply.id }),
  );
  await h.profiles();
  h.emit([
    roster(h.relay, "solo", [h.viewer.pubkey, h.person.pubkey, h.mine.pubkey]),
    metadata(h.relay, "solo", "Solo", 1_700_000_000, [
      ["t", "stream"],
      ["t", SOLO_LABEL],
    ]),
  ]);
  h.lists.add("example-ci", [{ channelId: "room" }, { channelId: "solo" }]);
  await h.unread.ensure();
  await flush();

  let badge: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
      badge = state;
    }),
  );
  const channelBold = (channelId: string) =>
    rowUnread(h.unread.snapshot({ kind: "channel", channelId }), false, false);
  const threadBold = () =>
    (h.unread.snapshot({ kind: "thread", channelId: "room", rootId: root.id })
      .row?.observedCount ?? 0) > 0;

  // Before local evidence loads, rows stay unread so unloaded person posts are not hidden.
  expect(channelBold("room")).toBe(true);
  expect(channelBold("solo")).toBe(true);
  expect(threadBold()).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 2 });
  h.emit([
    root,
    personChannel,
    agentChannel,
    personSolo,
    agentSolo,
    personReply,
    agentReply,
  ]);
  await flush();

  expect(channelBold("room")).toBe(true);
  expect(channelBold("solo")).toBe(true);
  expect(threadBold()).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 2 });

  // Reading the person's messages drops the quieted rows back to read once
  // channel live coverage is established.
  h.live.established(["room", "solo"]);
  await h.unread.markMessageRead("room", personChannel.id);
  await h.unread.markMessageRead("solo", personSolo.id);
  await h.unread.markMessageRead("room", personReply.id);
  expect(channelBold("room")).toBe(false);
  expect(channelBold("solo")).toBe(false);
  expect(threadBold()).toBe(false);
  expect(badge).toEqual({ unread: false, attention: 0 });
});

it("with relay unread on, unloaded person previews and capped repair never hide unread messages", async () => {
  // Part A: unloaded person previews in a quiet channel, a quiet Solo chat,
  // and a Solo chat with only one unrelated quiet thread all stay unread.
  const unloadedRows: Record<string, unknown>[] = [];
  const a = setup({
    relayPage: firstPage(unloadedRows, {
      totals: totals({ channel: 1, solo: 2 }),
    }),
  });
  const personRoom = message(a.person, "room", "human channel post", 11);
  const personSolo = message(a.person, "solo", "human solo post", 12);
  const personPartialSolo = message(
    a.person,
    "solo-partial",
    "human solo post",
    13,
  );
  const unrelatedRoot = message(a.viewer, "solo-partial", "other thread", 5);
  const previewOf = (event: RelayEvent) => ({
    id: event.id,
    pubkey: event.pubkey,
    created_at: event.created_at,
  });
  unloadedRows.push(
    { ...conversationRow("room"), preview: previewOf(personRoom) },
    {
      ...conversationRow("solo", { kind: "solo" }),
      preview: previewOf(personSolo),
    },
    {
      ...conversationRow("solo-partial", { kind: "solo" }),
      preview: previewOf(personPartialSolo),
    },
  );
  await a.profiles();
  for (const id of ["solo", "solo-partial"])
    a.emit([
      roster(a.relay, id, [a.viewer.pubkey, a.person.pubkey, a.mine.pubkey]),
      metadata(a.relay, id, id, 1_700_000_000, [
        ["t", "stream"],
        ["t", SOLO_LABEL],
      ]),
    ]);
  a.lists.add("example-ci", [
    { channelId: "room" },
    { channelId: "solo" },
    { channelId: "solo-partial", rootId: unrelatedRoot.id },
  ]);
  await a.unread.ensure();
  await flush();

  let badgeA: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(a.session, a.viewer.pubkey, ORIGIN, (state) => {
      badgeA = state;
    }),
  );
  expect(
    rowUnread(
      a.unread.snapshot({ kind: "channel", channelId: "room" }),
      false,
      false,
    ),
  ).toBe(true);
  expect(
    rowUnread(
      a.unread.snapshot({ kind: "channel", channelId: "solo" }),
      false,
      false,
    ),
  ).toBe(true);
  expect(
    rowUnread(
      a.unread.snapshot({ kind: "channel", channelId: "solo-partial" }),
      false,
      false,
    ),
  ).toBe(true);
  expect(badgeA).toEqual({ unread: true, attention: 2 });

  // Part B: person replies in a quiet thread, then a burst of agent messages
  // caps repair before the read position; only root + agent reply are loaded.
  const cappedRows: Record<string, unknown>[] = [];
  let repairBatch: RelayEvent[] = [];
  const b = setup({
    repair: () => repairBatch,
    relayPage: firstPage(cappedRows, {
      totals: totals({ thread: 1 }),
    }),
  });
  const root = message(b.viewer, "room", "question", 10);
  const replyTags = [["e", root.id, "", "reply"]];
  // Person replied at t=11 (never loaded); 500 agent posts fill repair from t=100..599.
  const agentReply = message(b.mine, "room", "agent reply", 599, replyTags);
  repairBatch = [
    ...Array.from({ length: 499 }, (_, index) =>
      message(b.mine, "room", `burst-${index}`, 100 + index, replyTags),
    ),
    agentReply,
  ];
  cappedRows.push({
    ...threadRow(root.id, "room"),
    preview: previewOf(agentReply),
  });
  await b.profiles();
  b.lists.add("example-ci", [{ channelId: "room" }]);
  b.emit([root]);
  await b.unread.ensure();
  await flush();

  let badgeB: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(b.session, b.viewer.pubkey, ORIGIN, (state) => {
      badgeB = state;
    }),
  );
  // Even though root and agentReply are loaded and agentReply is quiet, repair
  // was cut off at t=100 while the read position is before that, so the thread
  // and badge stay unread.
  expect(
    (b.unread.snapshot({ kind: "thread", channelId: "room", rootId: root.id })
      .row?.observedCount ?? 0) > 0,
  ).toBe(true);
  expect(badgeB).toEqual({ unread: true, attention: 1 });

  // Part C: thread with both a person's reply and an agent's reply loaded, but
  // not the thread root — thread snapshot coverage is "unknown", so the row
  // and badge stay unread until the root loads.
  const noRootRows: Record<string, unknown>[] = [];
  const c = setup({
    relayPage: firstPage(noRootRows, {
      totals: totals({ thread: 1 }),
    }),
  });
  const missingRoot = message(c.viewer, "room", "unloaded root", 10);
  const missingTags = [["e", missingRoot.id, "", "reply"]];
  const personInMissing = message(c.person, "room", "human", 11, missingTags);
  const agentInMissing = message(c.mine, "room", "agent", 12, missingTags);
  noRootRows.push({
    ...threadRow(missingRoot.id, "room"),
    preview: previewOf(agentInMissing),
  });
  await c.profiles();
  c.lists.add("example-ci", [{ channelId: "room" }]);
  await c.unread.ensure();
  c.emit([personInMissing, agentInMissing]);
  await flush();

  let badgeC: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(c.session, c.viewer.pubkey, ORIGIN, (state) => {
      badgeC = state;
    }),
  );
  expect(
    (c.unread.snapshot({
      kind: "thread",
      channelId: "room",
      rootId: missingRoot.id,
    }).row?.observedCount ?? 0) > 0,
  ).toBe(true);
  expect(badgeC).toEqual({ unread: true, attention: 1 });
});

it("with relay unread on, a busy unrelated channel capping repair does not unquiet read chats on live agent posts", async () => {
  const rows: Record<string, unknown>[] = [];
  let repairBatch: RelayEvent[] = [];
  const oldRoom = message(keypair(), "room", "old room", 10);
  const oldSolo = message(keypair(), "solo", "old solo", 10);
  const h = setup({
    repair: () => repairBatch,
    relayPage: firstPage(rows, {
      totals: totals({ solo: 1 }),
    }),
    relayWrite: async (body) => {
      const { intents } = body as {
        intents: Array<{ type: string; target: { channel_id: string } }>;
      };
      const echoed = intents.flatMap((intent) =>
        intent.type === "mark_through" && intent.target.channel_id === "solo"
          ? [
              conversationRow("solo", {
                kind: "solo",
                unread: false,
                preview: oldSolo.id,
              }),
            ]
          : [],
      );
      return Response.json(applied(intents.length, echoed));
    },
  });
  // 500 posts in an unrelated channel cap the shared repair batch at t=100,
  // newer than the quiet chats' read positions at t=10.
  repairBatch = Array.from({ length: 500 }, (_, index) =>
    message(h.person, "elsewhere", `busy-${index}`, 100 + index),
  );
  rows.push(
    conversationRow("room", { unread: false, preview: oldRoom.id }),
    conversationRow("solo", {
      kind: "solo",
      unread: true,
      preview: oldSolo.id,
    }),
  );
  await h.profiles();
  h.emit([
    roster(h.relay, "solo", [h.viewer.pubkey, h.person.pubkey, h.mine.pubkey]),
    metadata(h.relay, "solo", "Solo", 1_700_000_000, [
      ["t", "stream"],
      ["t", SOLO_LABEL],
    ]),
  ]);
  h.lists.add("example-ci", [{ channelId: "room" }, { channelId: "solo" }]);
  await h.unread.ensure();
  h.emit([oldRoom, oldSolo]);
  // Channel live routes establish after initial startup, then a confirmed read
  // (GET for room, echoed mark_through for solo) proves each row read under
  // continuous live coverage.
  h.live.established(["room", "solo"]);
  // Joining an unrelated channel triggers a post-established list read for room.
  h.emit([
    roster(h.relay, "after-live", [h.viewer.pubkey]),
    metadata(h.relay, "after-live", "after-live", 1_700_000_000, [
      ["t", "stream"],
    ]),
  ]);
  await h.unread.markThrough(
    { kind: "channel", channelId: "room" },
    oldRoom.id,
  );
  const soloHandle = h.unread.reading("solo");
  onTestFinished(() => soloHandle.dispose());
  await soloHandle.catchUp(oldSolo.id);
  await flush();

  let badge: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
      badge = state;
    }),
  );
  const channelBold = (channelId: string) =>
    rowUnread(h.unread.snapshot({ kind: "channel", channelId }), false, false);

  // Live quiet agent posts stay quiet even though repair was capped by "elsewhere".
  const liveRoom = message(h.mine, "room", "agent update", 700);
  const liveSolo = message(h.mine, "solo", "agent solo update", 701);
  h.emit([liveRoom], { phase: "live", channelId: "room" });
  h.emit([liveSolo], { phase: "live", channelId: "solo" });
  expect(channelBold("room")).toBe(false);
  expect(channelBold("solo")).toBe(false);
  expect(badge).toEqual({ unread: false, attention: 0 });

  // A live person post followed by an agent post still makes the chat unread.
  const personLive = message(h.person, "solo", "human", 704);
  const agentAfter = message(h.mine, "solo", "agent", 705);
  h.emit([personLive], { phase: "live", channelId: "solo" });
  h.emit([agentAfter], { phase: "live", channelId: "solo" });
  expect(channelBold("solo")).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 1 });
});

it("with relay unread on, a new thread behind a capped repair stays quiet once the relay lists it", async () => {
  const rows: Record<string, unknown>[] = [];
  const page = firstPage(rows, { totals: totals() });
  let repairBatch: RelayEvent[] = [];
  const h = setup({ repair: () => repairBatch, relayPage: page });
  const old = message(h.person, "room", "old", 10);
  repairBatch = Array.from({ length: 500 }, (_, index) =>
    message(h.person, "elsewhere", `busy-${index}`, 100 + index),
  );
  rows.push(conversationRow("room", { unread: false, preview: old.id }));
  await h.profiles();
  h.lists.add("example-ci", [{ channelId: "room" }]);
  await h.unread.ensure();
  h.emit([old]);
  h.live.established(["room"]);
  await h.unread.markThrough({ kind: "channel", channelId: "room" }, old.id);
  let badge: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
      badge = state;
    }),
  );

  const root = message(h.viewer, "room", "fresh topic", 700);
  const reply = message(h.mine, "room", "on it", 701, [
    ["e", root.id, "", "reply"],
  ]);
  h.emit([root], { phase: "live", channelId: "room" });
  h.emit([reply], { phase: "live", channelId: "room" });
  rows.push({
    ...threadRow(root.id, "room"),
    preview: {
      id: reply.id,
      pubkey: reply.pubkey,
      created_at: reply.created_at,
    },
  });
  Object.assign(page, { totals: totals({ thread: 1 }) });
  // Joining a channel reads the list, which brings the thread's row.
  h.emit([
    roster(h.relay, "joined", [h.viewer.pubkey]),
    metadata(h.relay, "joined", "joined", 1_700_000_000, [["t", "stream"]]),
  ]);
  await vi.waitFor(() =>
    expect(
      h.session.relayActivity?.snapshot().rows.get(`thread:${root.id}`)?.unread,
    ).toBe(true),
  );
  await flush();
  expect(
    (h.unread.snapshot({ kind: "thread", channelId: "room", rootId: root.id })
      .row?.observedCount ?? 0) > 0,
  ).toBe(false);
  expect(badge).toEqual({ unread: false, attention: 0 });

  // A person's reply followed by another agent reply turns the thread unread.
  const humanReply = message(h.person, "room", "question", 702, [
    ["e", root.id, "", "reply"],
  ]);
  const agentReply2 = message(h.mine, "room", "follow-up", 703, [
    ["e", root.id, "", "reply"],
  ]);
  h.emit([humanReply], { phase: "live", channelId: "room" });
  h.emit([agentReply2], { phase: "live", channelId: "room" });
  expect(
    (h.unread.snapshot({ kind: "thread", channelId: "room", rootId: root.id })
      .row?.observedCount ?? 0) > 0,
  ).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 1 });
});

it("with relay unread on, list reads during or in flight across a connection drop do not mark rows seen read", async () => {
  for (const race of ["during-drop", "across-drop"] as const) {
    let repairBatch: RelayEvent[] = [];
    let repairCalls = 0;
    let phase: "init" | "hold" | "during-drop" | "after-reconnect" = "init";
    let readCount = 0;
    let releaseInFlight: (() => void) | undefined;
    let inFlightStarted: (() => void) | undefined;
    let dropReadCount = 0;
    let heldReads = 0;
    const oldRoom = message(keypair(), "room", "old room", 10);
    const readPage = () =>
      Response.json(
        firstPage(
          [conversationRow("room", { unread: false, preview: oldRoom.id })],
          { totals: totals(), marker: `1.${++readCount}` },
        ),
      );
    const stored: RelayEvent[] = [];
    const h = setup({
      stored,
      repair: () => {
        repairCalls++;
        return repairBatch;
      },
      relayRead: async (path) => {
        if (path.includes("follows")) return Response.json({ follows: [] });
        if (phase === "init") return readPage();
        if (phase === "hold") {
          phase = "after-reconnect";
          inFlightStarted?.();
          await new Promise<void>((resolve) => {
            releaseInFlight = resolve;
          });
          return readPage();
        }
        if (phase === "during-drop") {
          dropReadCount++;
          phase = "after-reconnect";
          return readPage();
        }
        // Hold any post-reconnect list read so only the drop-era read has answered.
        heldReads++;
        return new Promise<Response>(() => {});
      },
    });
    stored.push(
      roster(h.relay, "room", [h.viewer.pubkey]),
      metadata(h.relay, "room", "room", 1_700_000_000, [["t", "stream"]]),
    );
    await h.profiles();
    h.lists.add("example-ci", [{ channelId: "room" }]);
    await h.unread.ensure();
    h.emit([oldRoom]);
    await h.unread.markThrough(
      { kind: "channel", channelId: "room" },
      oldRoom.id,
    );
    await flush();

    let badge: CommunityUnread | undefined;
    onTestFinished(
      observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
        badge = state;
      }),
    );
    const channelBold = () =>
      rowUnread(
        h.unread.snapshot({ kind: "channel", channelId: "room" }),
        false,
        false,
      );
    const triggerListRead = (id: string) => {
      h.emit([
        roster(h.relay, id, [h.viewer.pubkey]),
        metadata(h.relay, id, id, 1_700_000_000, [["t", "stream"]]),
      ]);
    };

    if (race === "across-drop") {
      phase = "hold";
      const started = new Promise<void>((resolve) => {
        inFlightStarted = resolve;
      });
      triggerListRead("join-before-drop");
      await started;
    }

    // Connection drops; while offline a person posts at t=11 (never loaded)
    // and 500 agent posts cap repair at t=100..599.
    h.live.state({ status: "retrying", routes: [] });
    if (race === "during-drop") {
      phase = "during-drop";
      triggerListRead("join-during-drop");
      await vi.waitFor(() => expect(dropReadCount).toBe(1));
      await flush();
    }

    const callsBeforeReconnect = repairCalls;
    repairBatch = Array.from({ length: 500 }, (_, index) =>
      message(h.mine, "room", `burst-${index}`, 100 + index),
    );
    h.live.state({ status: "connected", routes: [] });
    h.live.established();
    h.live.established(["room"]);
    if (race === "across-drop") {
      releaseInFlight?.();
      await flush();
    }
    await vi.waitFor(() =>
      expect(repairCalls).toBeGreaterThan(callsBeforeReconnect),
    );
    await vi.waitFor(() =>
      expect(
        h.unread.snapshot({ kind: "channel", channelId: "room" }).freshness,
      ).toBe("observed"),
    );
    await flush();

    // Start a post-reconnect list read so the store notifies listeners after
    // reconnect before the live agent post arrives.
    triggerListRead("join-after-reconnect");
    await vi.waitFor(() => expect(heldReads).toBeGreaterThan(0));

    // A live agent post arrives; because no post-reconnect list read has
    // confirmed "room" read and repair was capped, "room" stays unread.
    const liveAgent = message(h.mine, "room", "after reconnect", 700);
    h.emit([liveAgent], { phase: "live", channelId: "room" });
    expect(
      h.session.relayActivity?.snapshot().rows.get("channel:room")?.unread,
    ).toBe(true);
    expect(channelBold()).toBe(true);
    expect(badge).toEqual({ unread: true, attention: 0 });
  }
});

it("with relay unread on, a held or failing post-reconnect repair keeps quiet rows unread until repair settles", async () => {
  for (const mode of ["held", "failed"] as const) {
    let repairCount = 0;
    let resumeRepair: (() => void) | undefined;
    let repairInFlight: (() => void) | undefined;
    const secondStarted = new Promise<void>((resolve) => {
      repairInFlight = resolve;
    });
    const stored: RelayEvent[] = [];
    const rows = [conversationRow("room", { unread: false })];
    const h = setup({
      stored,
      repair: async () => {
        repairCount++;
        if (repairCount === 2) {
          if (mode === "failed") throw new Error("repair failed");
          repairInFlight?.();
          await new Promise<void>((resolve) => {
            resumeRepair = resolve;
          });
        }
        return [];
      },
      relayPage: firstPage(rows, { totals: totals() }),
    });
    stored.push(
      roster(h.relay, "room", [h.viewer.pubkey, h.mine.pubkey]),
      metadata(h.relay, "room", "room", 1_700_000_000, [["t", "stream"]]),
    );
    await h.profiles();
    h.lists.add("example-ci", [{ channelId: "room" }]);
    await h.unread.ensure();
    await flush();

    let badge: CommunityUnread | undefined;
    onTestFinished(
      observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
        badge = state;
      }),
    );
    const roomNotified: boolean[] = [];
    const roomBold = () =>
      rowUnread(
        h.unread.snapshot({ kind: "channel", channelId: "room" }),
        false,
        false,
      );
    onTestFinished(
      h.unread.subscribe({ kind: "channel", channelId: "room" }, () =>
        roomNotified.push(roomBold()),
      ),
    );

    h.live.state({ status: "retrying", routes: [] });
    h.live.state({ status: "connected", routes: [] });
    h.live.established();
    h.live.established(["room"]);
    if (mode === "held") await secondStarted;
    else {
      await vi.waitFor(() => expect(repairCount).toBe(2));
      await flush();
    }

    // Live quiet agent post flips freshness to "observed", but owing is still
    // true while repair is held or failed, so the row and badge stay unread.
    const agentPost = message(h.mine, "room", `live-${mode}`, 50);
    h.emit([agentPost], { phase: "live", channelId: "room" });
    expect(
      h.unread.snapshot({ kind: "channel", channelId: "room" }).freshness,
    ).toBe("observed");
    expect(roomBold()).toBe(true);
    expect(badge).toEqual({ unread: true, attention: 0 });

    if (mode === "held") {
      // Once repair finishes cleanly, row subscribers and badge update to quiet.
      resumeRepair?.();
      await vi.waitFor(() => expect(roomBold()).toBe(false));
      expect(roomNotified.at(-1)).toBe(false);
      expect(badge).toEqual({ unread: false, attention: 0 });
    }
  }
});

it("with relay unread on, a thread listed via an old unloaded mention keeps a person's reply unread", async () => {
  const rows: Record<string, unknown>[] = [];
  const h = setup({
    relayPage: firstPage(rows, { totals: totals({ thread: 1 }) }),
  });
  // Root authored by someone else; viewer never replied here (the mention that
  // put this thread on the relay's list is too old to be loaded).
  const other = keypair();
  const root = message(other, "room", "old topic", 10);
  const replyTags = [["e", root.id, "", "reply"]];
  const personReply = message(
    h.person,
    "room",
    "untagged human reply",
    20,
    replyTags,
  );
  const agentReply = message(
    h.mine,
    "room",
    "quiet agent reply",
    21,
    replyTags,
  );
  rows.push({
    ...threadRow(root.id, "room"),
    preview: {
      id: agentReply.id,
      pubkey: agentReply.pubkey,
      created_at: agentReply.created_at,
    },
  });
  await h.profiles();
  h.lists.add("example-ci", [{ channelId: "room" }]);
  await h.unread.ensure();
  h.emit([root, personReply, agentReply]);
  await flush();

  let badge: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
      badge = state;
    }),
  );
  // Relay lists the thread as ours, so the person's reply keeps thread & badge
  // unread even though local conversation inference doesn't know we're in it.
  expect(
    (h.unread.snapshot({ kind: "thread", channelId: "room", rootId: root.id })
      .row?.observedCount ?? 0) > 0,
  ).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 1 });
});

it("with relay unread on, same-second/slow-clock posts and channel-bottom reads never hide unread messages", async () => {
  // Part A: same-second and slow-clock person posts against a timestamp frontier
  // (both without and with confirmed live-read coverage).
  for (const personAt of [100, 95] as const) {
    const readMsg = message(keypair(), "room", "read anchor", 100);
    const rows = [
      conversationRow("room", { unread: false, preview: readMsg.id }),
    ];
    const h = setup({
      relayPage: firstPage(rows, { totals: totals() }),
    });
    const personMsg = message(h.person, "room", "arrived after read", personAt);
    const agentMsg = message(h.mine, "room", "agent update", 105);
    await h.profiles();
    h.lists.add("example-ci", [{ channelId: "room" }]);
    await h.unread.ensure();
    h.emit([readMsg]);
    h.live.established(["room"]);
    // Confirm room read under live coverage and advance NIP-RS frontier to t=100.
    h.emit([
      roster(h.relay, "sync-room", [h.viewer.pubkey]),
      metadata(h.relay, "sync-room", "sync-room", 1_700_000_000, [
        ["t", "stream"],
      ]),
    ]);
    await h.unread.markThrough(
      { kind: "channel", channelId: "room" },
      readMsg.id,
    );
    await flush();

    // Person posts at t=100 (same second) or t=95 (slow clock), then quiet agent posts.
    h.emit([personMsg], { phase: "live", channelId: "room" });
    h.emit([agentMsg], { phase: "live", channelId: "room" });

    let badge: CommunityUnread | undefined;
    onTestFinished(
      observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
        badge = state;
      }),
    );
    expect(
      h.session.relayActivity?.snapshot().rows.get("channel:room")?.unread,
    ).toBe(true);
    expect(
      rowUnread(
        h.unread.snapshot({ kind: "channel", channelId: "room" }),
        false,
        false,
      ),
    ).toBe(true);
    expect(badge).toEqual({ unread: true, attention: 0 });
  }

  // Part B: reading the channel bottom must not zero an independent thread's unread.
  const rows: Record<string, unknown>[] = [];
  const h = setup({
    relayPage: firstPage(rows, { totals: totals({ thread: 1 }) }),
  });
  const root = message(h.viewer, "room", "thread root", 10);
  const replyTags = [["e", root.id, "", "reply"]];
  const personReply = message(h.person, "room", "unseen reply", 11, replyTags);
  const channelBottom = message(h.viewer, "room", "later channel post", 20);
  const agentReply = message(h.mine, "room", "quiet reply", 30, replyTags);
  rows.push(
    conversationRow("room", { unread: false, preview: channelBottom.id }),
    {
      ...threadRow(root.id, "room"),
      preview: {
        id: agentReply.id,
        pubkey: agentReply.pubkey,
        created_at: agentReply.created_at,
      },
    },
  );
  await h.profiles();
  h.lists.add("example-ci", [{ channelId: "room" }]);
  await h.unread.ensure();
  h.emit([root, personReply, channelBottom, agentReply]);
  // Advance the channel frontier past personReply without reading the thread.
  await h.unread.markThrough(
    { kind: "channel", channelId: "room" },
    channelBottom.id,
  );
  await flush();

  let badge: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
      badge = state;
    }),
  );
  expect(
    (h.unread.snapshot({ kind: "thread", channelId: "room", rootId: root.id })
      .row?.observedCount ?? 0) > 0,
  ).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 1 });
});

it("with relay unread on, pre-replay reads and unconfirmed or partial mark-through never mark a row clean", async () => {
  const rows: Record<string, unknown>[] = [];
  let repairBatch: RelayEvent[] = [];
  const oldRoom = message(keypair(), "room", "old room", 10);
  const oldSolo = message(keypair(), "solo", "old solo", 10);
  const h = setup({
    repair: () => repairBatch,
    relayPage: firstPage(rows, { totals: totals({ solo: 1 }) }),
    // Partial mark_through returns applied with echoed row STILL unread.
    relayWrite: async (body) => {
      const { intents } = body as { intents: unknown[] };
      return Response.json(
        applied(intents.length, [
          conversationRow("solo", {
            kind: "solo",
            unread: true,
            preview: oldSolo.id,
          }),
        ]),
      );
    },
  });
  repairBatch = Array.from({ length: 500 }, (_, index) =>
    message(h.person, "elsewhere", `busy-${index}`, 100 + index),
  );
  rows.push(
    conversationRow("room", { unread: false, preview: oldRoom.id }),
    conversationRow("solo", {
      kind: "solo",
      unread: true,
      preview: oldSolo.id,
    }),
  );
  await h.profiles();
  h.emit([
    roster(h.relay, "solo", [h.viewer.pubkey, h.person.pubkey, h.mine.pubkey]),
    metadata(h.relay, "solo", "Solo", 1_700_000_000, [
      ["t", "stream"],
      ["t", SOLO_LABEL],
    ]),
  ]);
  h.lists.add("example-ci", [{ channelId: "room" }, { channelId: "solo" }]);
  await h.unread.ensure();
  h.emit([oldRoom, oldSolo]);
  await flush();

  let badge: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
      badge = state;
    }),
  );
  const channelBold = (channelId: string) =>
    rowUnread(h.unread.snapshot({ kind: "channel", channelId }), false, false);

  // Startup read finished BEFORE channel live routes established: must NOT
  // mark room clean even after room establishes without a subsequent read.
  h.live.established(["room", "solo"]);
  const liveRoom = message(h.mine, "room", "agent update", 700);
  h.emit([liveRoom], { phase: "live", channelId: "room" });
  expect(channelBold("room")).toBe(true);

  // Partial mark_through on solo leaves relay row unread: must NOT mark solo clean.
  await h.unread.markThrough(
    { kind: "channel", channelId: "solo" },
    oldSolo.id,
  );
  await flush();
  const liveSolo = message(h.mine, "solo", "agent solo update", 701);
  h.emit([liveSolo], { phase: "live", channelId: "solo" });
  expect(channelBold("solo")).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 1 });
});

it("with relay unread on, background lookup batches do not synchronously recalculate Inbox", async () => {
  const parent = message(keypair(), "room", "unloaded parent", 10);
  const reply = message(keypair(), "room", "reply to unloaded", 11, [
    ["e", parent.id, "", "reply"],
  ]);
  let resolveLookup: (() => void) | undefined;
  const lookupStarted = new Promise<void>((resolve) => {
    resolveLookup = resolve;
  });
  let releaseLookup: (() => void) | undefined;
  const viewer = keypair(),
    relay = keypair();
  const lists = contributions();
  let liveCallbacks: LiveCallbacks | undefined;
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope: ORIGIN,
      query: async (filters) => {
        if (filters.some((f) => f.ids?.includes(parent.id))) {
          resolveLookup?.();
          await new Promise<void>((resolve) => {
            releaseLookup = resolve;
          });
          return [parent];
        }
        return [];
      },
      media: () => undefined,
      activityApi: {
        request: async (_path, body) =>
          body
            ? Response.json(
                applied((body as { intents: unknown[] }).intents.length),
              )
            : Response.json(firstPage([], { totals: totals() })),
      },
      readState: {
        decode: async () => [],
        sign: async () => {
          throw new Error("Not publishing");
        },
        publish: async () => {},
      },
      subscribe(callbacks) {
        liveCallbacks = callbacks;
        callbacks.state({ status: "connected", routes: [] });
        return { update() {}, retry() {}, dispose() {} };
      },
    },
    {
      readStateFloor: () => 0,
      activityMode: "on",
      activityStorage: memoryStorage(undefined, {
        v: 1,
        carried: true,
        mutesMoved: true,
      }),
      quietAgents: lists.registry,
      readStateStorage: {
        capture: async () => readJournal(newReadJournal(), viewer.pubkey),
        async update(change) {
          return readJournal(change(newReadJournal()), viewer.pubkey);
        },
        close() {},
      },
      readPublisherLock: async (_signal, work) => work(),
    },
  );
  owners.push(owner);
  onTestFinished(() => lists.registry.dispose());
  liveCallbacks?.receive([
    roster(relay, "room", [viewer.pubkey]),
    metadata(relay, "room", "room", 1_700_000_000, [["t", "stream"]]),
  ]);
  await owner.session.unread.ensure();
  await flush();

  let inboxNotified = 0;
  onTestFinished(
    owner.session.unread.subscribeInbox(() => {
      inboxNotified++;
    }),
  );
  // Emit a reply whose parent triggers a background lookup batch (no quiet list).
  liveCallbacks?.receive([reply]);
  // Trigger snapshot so undecided reply queues the lookup.
  owner.session.unread.snapshot({ kind: "channel", channelId: "room" });
  await lookupStarted;
  const beforeFinish = inboxNotified;
  releaseLookup?.();
  // Drain microtasks only (not the deferred Inbox coalesce timer).
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(inboxNotified).toBe(beforeFinish);
});

it("with relay unread on, a quiet Solo timeline post does not double-count alongside a person's thread reply", async () => {
  const rows: Record<string, unknown>[] = [];
  const h = setup({
    relayPage: firstPage(rows, {
      totals: totals({ solo: 1, thread: 1 }),
    }),
  });
  const soloRoot = message(h.viewer, "solo", "topic", 10);
  const personReply = message(h.person, "solo", "human thread reply", 11, [
    ["e", soloRoot.id, "", "reply"],
  ]);
  const agentTopLevel = message(h.mine, "solo", "agent status", 12);
  rows.push(
    conversationRow("solo", { kind: "solo", preview: agentTopLevel.id }),
    threadRow(soloRoot.id, "solo", { preview: personReply.id }),
  );
  await h.profiles();
  h.emit([
    roster(h.relay, "solo", [h.viewer.pubkey, h.person.pubkey, h.mine.pubkey]),
    metadata(h.relay, "solo", "Solo", 1_700_000_000, [
      ["t", "stream"],
      ["t", SOLO_LABEL],
    ]),
  ]);
  h.lists.add("example-ci", [{ channelId: "solo" }]);
  await h.unread.ensure();
  h.live.established(["solo"]);
  h.emit([soloRoot, personReply, agentTopLevel]);
  await flush();

  let badge: CommunityUnread | undefined;
  onTestFinished(
    observeCommunityUnread(h.session, h.viewer.pubkey, ORIGIN, (state) => {
      badge = state;
    }),
  );
  expect(
    rowUnread(
      h.unread.snapshot({ kind: "channel", channelId: "solo" }),
      false,
      false,
    ),
  ).toBe(false);
  expect(
    (h.unread.snapshot({
      kind: "thread",
      channelId: "solo",
      rootId: soloRoot.id,
    }).row?.observedCount ?? 0) > 0,
  ).toBe(true);
  expect(badge).toEqual({ unread: true, attention: 1 });
});

it("a Solo chat's row never shows a quiet agent message", async () => {
  const h = setup();
  await h.profiles();
  h.emit([
    roster(h.relay, "solo", [h.viewer.pubkey, h.agent.pubkey]),
    metadata(h.relay, "solo", "Solo", 1_700_000_000, [
      ["t", "stream"],
      ["t", SOLO_LABEL],
    ]),
  ]);
  h.lists.add("example-ci", [{ channelId: "solo" }]);
  const said = message(h.person, "solo", "from a person", 11);
  h.emit([said, message(h.agent, "solo", "from the agent", 12)]);
  const row = h.unread.inbox().items.find((item) => item.channelId === "solo");
  expect(row).toMatchObject({ authorId: h.person.pubkey, createdAt: 11 });
});

it("Activity names the verified agent behind a relayed thread reply, the viewer's or a teammate's", async () => {
  const h = setup();
  await h.profiles();
  const teammate = keypair();
  const theirs = keypair();
  h.emit([
    profile(teammate, { name: "Sam" }),
    eventDto(await ownedProfile(theirs, teammate, "Theirs")),
  ]);
  await vi.waitFor(() =>
    expect(h.session.profiles.owner?.(theirs.pubkey)).toBe(teammate.pubkey),
  );
  h.lists.add("example-review", [{ channelId: "room" }], "count");
  const root = message(h.person, "room", "root", 10);
  const reply = (key: typeof teammate, agent: string, at: number) =>
    message(key, "room", "@you", at, [
      ["e", root.id, "", "reply"],
      ["p", h.viewer.pubkey],
      ["relayed-from", agent],
    ]);
  h.emit([root, reply(h.viewer, h.mine.pubkey, 11)]);
  const authors = () =>
    h.unread.activity("room").items?.map((item) => item.authorId);
  expect(authors()).toEqual([h.mine.pubkey]);
  h.emit([reply(teammate, theirs.pubkey, 12)]);
  expect(authors()).toEqual([theirs.pubkey]);
});

it("a retained agent message keeps its classification after its list goes, for recency and live delivery", async () => {
  const h = setup();
  await h.profiles();
  const teammate = keypair();
  const theirs = keypair();
  h.emit([
    profile(teammate, { name: "Sam" }),
    eventDto(await ownedProfile(theirs, teammate, "Theirs")),
  ]);
  await vi.waitFor(() =>
    expect(h.session.profiles.owner?.(theirs.pubkey)).toBe(teammate.pubkey),
  );
  const list = h.lists.add("example-ci", [{ channelId: "room" }], "count");
  const said = message(h.agent, "room", "agent", 11);
  // A teammate's relay of their agent's counted mention.
  const relay = message(teammate, "room", "@you", 12, [
    ["p", h.viewer.pubkey],
    ["relayed-from", theirs.pubkey],
  ]);
  h.emit([said, relay]);
  const incoming = (event: RelayEvent) => ({
    channelId: "room",
    messageId: event.id,
    createdAt: event.created_at,
    authorId: event.pubkey,
    previewContent: event.content,
    ...(event === relay ? { relayedFrom: theirs.pubkey } : {}),
  });
  expect(h.session.quietAgentEvent(said)).toBe(true);
  expect(h.session.quietRelayedAgent(incoming(relay))).toBe(theirs.pubkey);
  list.remove();
  expect(h.session.quietAgentEvent(said)).toBe(true);
  // A live copy after replay stays quiet, and a mention stays the agent's.
  expect(h.session.quietAgentIncoming(incoming(said))).toBe(true);
  expect(h.session.quietAgentIncoming(incoming(relay), true)).toBe(false);
  expect(h.session.quietRelayedAgent(incoming(relay))).toBe(theirs.pubkey);
});

it("a thread reply whose ancestry arrives later steps recency back", async () => {
  const h = setup();
  await h.profiles();
  const lastActivity = () =>
    h.session.channels.list().channels.find((item) => item.id === "room")
      ?.lastActivityAt;
  const root = message(h.agent, "room", "agent root", 11);
  const reply = message(h.agent, "room", "agent reply", 12, [
    ["e", root.id, "", "reply"],
  ]);
  h.lists.add("example-review", [{ channelId: "room", rootId: root.id }]);
  h.emit([message(h.person, "room", "person", 10)]);
  // Marks only its parent, which isn't retained yet.
  const deeper = message(h.agent, "room", "agent deeper down", 13, [
    ["e", reply.id, "", "reply"],
  ]);
  h.emit([deeper]);
  expect(lastActivity()).toBe(13);
  h.emit([root, reply]);
  await vi.waitFor(() => expect(lastActivity()).toBe(10));
});

it("a reply only Recent holds steps back once people's messages place it in a quiet thread", async () => {
  const root = message(keypair(), "room", "root", 10);
  const parent = message(keypair(), "room", "parent", 11, [
    ["e", root.id, "", "reply"],
  ]);
  const h = setup({ activity: async () => [reply] });
  // Marks only its parent, which nothing retains yet.
  const reply = message(h.agent, "room", "agent reply", 12, [
    ["e", parent.id, "", "reply"],
  ]);
  await h.profiles();
  h.lists.add("example-review", [{ channelId: "room", rootId: root.id }]);
  const lastActivity = () =>
    h.session.channels.list().channels.find((item) => item.id === "room")
      ?.lastActivityAt;
  const release = h.session.channels.demandActivity?.();
  assert(release);
  onTestFinished(release);
  await vi.waitFor(() => expect(lastActivity()).toBe(12));
  h.emit([root, parent]);
  await vi.waitFor(() => expect(lastActivity()).toBe(11));
});

it("a quiet forum's agent posts and comments, and agents-only posts, leave Recent alone", async () => {
  const forum = (key: ReturnType<typeof keypair>, kind: number, at: number) =>
    signed(key, {
      kind,
      created_at: at,
      content: "forum",
      tags: [["h", "board"]],
    });
  const h = setup({
    // Each channel's newest activity, as the relay's read returns it.
    activity: async (ids) =>
      ids.flatMap((id) =>
        id === "board"
          ? [forum(h.agent, 45001, 12), forum(h.agent, 45003, 13)]
          : id === "desk"
            ? [
                message(h.agent, "desk", "coordination", 14, [
                  ["audience", "agents"],
                  ["p", h.viewer.pubkey],
                ]),
              ]
            : id === "room"
              ? [message(h.person, "room", "person", 20)]
              : [],
      ),
  });
  await h.profiles();
  h.emit([
    roster(h.relay, "board", [h.viewer.pubkey]),
    metadata(h.relay, "board", "Board", 1_700_000_000, [["t", "forum"]]),
  ]);
  h.emit([
    roster(h.relay, "desk", [h.viewer.pubkey]),
    metadata(h.relay, "desk", "Desk", 1_700_000_000, [["t", "stream"]]),
  ]);
  h.lists.add("example-ci", [{ channelId: "board" }]);
  // Mentions count here, but no mention makes an agents-only post count.
  h.lists.add("example-review", [{ channelId: "desk" }], "count");
  const lastActivity = (id: string) =>
    h.session.channels.list().channels.find((item) => item.id === id)
      ?.lastActivityAt;
  const release = h.session.channels.demandActivity?.();
  assert(release);
  onTestFinished(release);
  await vi.waitFor(() => expect(lastActivity("room")).toBe(20));
  expect(lastActivity("board")).toBeUndefined();
  expect(lastActivity("desk")).toBeUndefined();
});

it("people's messages that place an agent's mention in a counting thread move recency up to it", async () => {
  const h = setup();
  await h.profiles();
  const root = message(h.person, "room", "root", 10);
  const parent = message(h.person, "room", "parent", 11, [
    ["e", root.id, "", "reply"],
  ]);
  h.lists.add("example-ci", [{ channelId: "room" }]);
  h.lists.add(
    "example-review",
    [{ channelId: "room", rootId: root.id }],
    "count",
  );
  const lastActivity = () =>
    h.session.channels.list().channels.find((item) => item.id === "room")
      ?.lastActivityAt;
  // Marks only its parent, which nothing retains yet, so the channel's
  // quiet list holds it for now.
  h.emit([
    message(h.agent, "room", "@you", 13, [
      ["e", parent.id, "", "reply"],
      ["p", h.viewer.pubkey],
    ]),
  ]);
  expect(lastActivity()).toBeUndefined();
  h.emit([root, parent]);
  await vi.waitFor(() => expect(lastActivity()).toBe(13));
});

it("a background parent lookup that places a reply only Recent holds in a quiet thread steps recency back", async () => {
  const root = message(keypair(), "room", "root", 9);
  const parent = message(keypair(), "room", "parent", 10, [
    ["e", root.id, "", "reply"],
  ]);
  const h = setup({ activity: async () => [reply], stored: [parent] });
  // Both mark only the parent, which nothing retains yet.
  const reply = message(h.agent, "room", "agent reply", 12, [
    ["e", parent.id, "", "reply"],
  ]);
  await h.profiles();
  h.lists.add("example-review", [{ channelId: "room", rootId: root.id }]);
  h.emit([root]);
  const lastActivity = () =>
    h.session.channels.list().channels.find((item) => item.id === "room")
      ?.lastActivityAt;
  const release = h.session.channels.demandActivity?.();
  assert(release);
  onTestFinished(release);
  await vi.waitFor(() => expect(lastActivity()).toBe(12));
  // Whether a person's sibling reply counts depends on its conversation, so
  // reading the count makes unread fetch the parent in the background.
  h.emit([
    message(h.person, "room", "sibling", 11, [["e", parent.id, "", "reply"]]),
  ]);
  h.count("room");
  await vi.waitFor(() => expect(lastActivity()).toBe(11));
});

it("recency follows unread: back to the newest person's message when a sender turns out an agent, up when its mention starts counting", async () => {
  const h = setup();
  const lastActivity = () =>
    h.session.channels.list().channels.find((item) => item.id === "room")
      ?.lastActivityAt;
  const list = h.lists.add("example-ci", [{ channelId: "room" }]);
  h.emit([message(h.person, "room", "person", 10)]);
  h.emit([message(h.agent, "room", "agent, not yet known", 20)]);
  // Older than the agent's message, so it can't advance Recent.
  h.emit([message(h.person, "room", "person, replayed", 15)]);
  expect(lastActivity()).toBe(20);
  h.emit([profile(h.agent, { name: "Builder", is_agent: true })]);
  await vi.waitFor(() => expect(lastActivity()).toBe(15));
  h.emit([message(h.agent, "room", "@you", 30, [["p", h.viewer.pubkey]])]);
  expect(lastActivity()).toBe(15);
  list.mentions("count");
  await vi.waitFor(() => expect(lastActivity()).toBe(30));
});

it("a reply unread doesn't hold yet is placed in its thread through retained ancestors", async () => {
  const h = setup();
  await h.profiles();
  const root = message(h.agent, "room", "agent root", 11);
  const child = message(h.agent, "room", "agent reply", 12, [
    ["e", root.id, "", "reply"],
  ]);
  h.lists.add("example-review", [{ channelId: "room", rootId: root.id }]);
  h.emit([root, child]);
  const later = message(h.agent, "room", "agent, newer", 13, [
    ["e", child.id, "", "reply"],
  ]);
  expect(h.session.quietAgentEvent(later)).toBe(true);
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

it("a list whose subscribe or unsubscribe throws is still read, then released with its plugin", () => {
  let entries: Contribution<QuietAgentConversations>[] = [];
  const changed = new Set<() => void>();
  const registry = createQuietAgentRegistry({
    snapshot: () => entries,
    subscribe(listener) {
      changed.add(listener);
      return () => void changed.delete(listener);
    },
  });
  onTestFinished(() => registry.dispose());
  const list = (pluginId: string, channelId: string, subscribe: () => never) =>
    Object.freeze({
      id: "conversations",
      key: `${pluginId}/conversations`,
      pluginId,
      revision: "1",
      conversations: () => [{ channelId }],
      subscribe,
    });
  const unsubscribed = vi.fn(() => {
    throw new Error("Example unsubscribe failure");
  });
  entries = [
    list("a-plugin", "room", () => {
      throw new Error("Example subscribe failure");
    }),
    list("b-plugin", "elsewhere", (() => unsubscribed) as never),
  ];
  for (const listener of [...changed]) listener();
  const view = registry.view({ viewer: "v", communityOrigin: ORIGIN });
  expect(view.names("room")).toBe(true);
  expect(view.names("elsewhere")).toBe(true);
  entries = [];
  expect(() => {
    for (const listener of [...changed]) listener();
  }).not.toThrow();
  expect(unsubscribed).toHaveBeenCalledTimes(1);
  expect(view.names("room")).toBe(false);
  expect(view.names("elsewhere")).toBe(false);
});
