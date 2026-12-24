import { afterEach, expect, it, vi } from "vitest";
import type { Agent, Agents } from "../agents/service";
import type { RelayData, RelaySnapshot } from "../relay/service";
import type { ChannelSummary } from "../relay/contracts";
import type { EventData, ReadFilter } from "../relay/events";
import { matchesEvent } from "../relay/projection";
import { remoteVoiceCalls, withRemoteVoiceCalls } from "./remote-dm-voice";
import { createHuddleVoices } from "./voice";
import type { Huddles, HuddleSnapshot } from "./service";
import type { HuddleBridge, HuddleUpdate } from "./bridge";

const owner = "a".repeat(64),
  peer = "b".repeat(64),
  authority = "c".repeat(64),
  otherPeer = "0".repeat(64);
const parent = "00000000-0000-4000-8000-000000000001",
  room = "00000000-0000-4000-8000-000000000002";
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of cleanups.splice(0).reverse()) await stop();
});
function fixture(channelType: "dm" | "solo" = "dm") {
  const channels = new Set<() => void>(),
    choiceListeners = new Set<() => void>(),
    views = new Set<(event: EventData) => void>(),
    connections = new Set<() => void>(),
    local = new Set<() => void>();
  const subscribe = (set: Set<() => void>) => (fn: () => void) => {
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  };
  const now = Math.floor(Date.now() / 1000);
  const event = (
    kind: number,
    author: string,
    at = now,
    member = owner,
    admission = "phone",
    generation = "1",
  ): EventData => ({
    id: `${kind}-${at}-${author}`,
    pubkey: author,
    kind,
    created_at: at,
    content: JSON.stringify({
      ephemeral_channel_id: room,
      generation,
      admission_id: admission,
    }),
    tags: [
      ["h", parent],
      ["p", member],
    ],
  });
  let recent = [event(48100, owner, now - 2)];
  const others: ChannelSummary[] = [];
  const chat = {
    id: parent,
    name: "Codex",
    channelType,
    archived: false,
    members: channelType === "solo" ? [owner, otherPeer, peer] : [owner, peer],
    viewerMembership: { pubkey: owner, joined: true },
  };
  const backing = {
    id: room,
    name: "Huddle",
    huddle: true,
    parentChannelId: parent,
    members: [owner, peer],
  };
  const agent = {
    pubkey: peer,
    key: peer,
    owner,
    relay: "https://example.org",
    type: "buzz.codex/codex",
    place: "here",
    name: "Codex",
  } as Agent;
  const input = vi.fn(),
    close = vi.fn();
  const voice = vi.fn(async () => ({ input, close }));
  const running =
    channelType === "solo"
      ? [{ ...agent, pubkey: otherPeer, key: otherPeer }, agent]
      : [agent];
  const selectable = new Set(running.map(({ pubkey }) => pubkey));
  const agents = {
    snapshot: () => ({ status: "ready", running }),
    subscribe: subscribe(channels),
    types: () => [
      { key: "buzz.codex/codex", voice },
      { key: "buzz.claude/claude", voice },
    ],
    reserveVoice: () => () => {},
  } as unknown as Agents;
  function observe(filters: readonly ReadFilter[]) {
    const matches = (event: EventData) =>
      filters.some((filter) => matchesEvent(event, filter));
    let events = recent.filter(matches);
    const listeners = new Set<() => void>();
    const receive = (event: EventData) => {
      if (!matches(event)) return;
      events = [...events, event];
      for (const listener of listeners) listener();
    };
    views.add(receive);
    return {
      snapshot: () => ({ events, status: "ready" }),
      subscribe: subscribe(listeners),
      refresh: async () => {},
      dispose() {
        views.delete(receive);
        listeners.clear();
      },
    };
  }
  let connection = {
    status: "ready",
    scope: "scope",
    viewer: owner,
    origin: "https://example.org",
    session: {
      viewer: owner,
      relayAuthor: authority,
      observe,
      channels: {
        list: vi.fn(() => ({ channels: [chat, backing, ...others] })),
        get: (id: string) => (id === room ? backing : chat),
        resolve: vi.fn(async () => {}),
        subscribeList: subscribe(channels),
      },
      agentChoices: {
        snapshot: () => ({
          selectable: [...selectable].map((pubkey) => ({ pubkey })),
        }),
        subscribe: subscribe(choiceListeners),
        ensure: vi.fn(),
      },
    },
  } as unknown as RelaySnapshot;
  const relay = {
    snapshot: () => connection,
    subscribe: subscribe(connections),
  } as RelayData;
  let localCall: HuddleSnapshot = {
    phase: "idle",
    muted: false,
    participants: [],
  };
  const huddles = {
    snapshot: () => localCall,
    subscribe: subscribe(local),
    voiceListening: vi.fn(),
    voiceThinking: vi.fn(),
  } as unknown as Huddles;
  const remote = remoteVoiceCalls(relay, agents);
  cleanups.push(() => remote.dispose());
  let receive: ((event: HuddleUpdate) => void) | undefined;
  const bridge: HuddleBridge = {
    available: true,
    open: vi.fn(async (_id, _target, _room, callback) => {
      receive = callback;
      callback({ type: "connected", room, participants: [owner, peer] });
    }),
    close: vi.fn(async () => {}),
    touch: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
  };
  const report = vi.fn();
  const stop = createHuddleVoices(
    withRemoteVoiceCalls(huddles, remote),
    agents,
    relay,
    bridge,
    report,
  );
  cleanups.push(stop);
  return {
    remote,
    bridge,
    voice,
    close,
    input,
    report,
    resolve: connection.session.channels.resolve as ReturnType<typeof vi.fn>,
    list: connection.session.channels.list as ReturnType<typeof vi.fn>,
    others,
    chat,
    backing,
    agent,
    running,
    evictRecent() {
      recent = [];
    },
    emit(
      kind: number,
      author = authority,
      at = now,
      member = owner,
      admission = "phone",
      generation = "1",
    ) {
      const next = event(kind, author, at, member, admission, generation);
      recent = [...recent, next];
      for (const receive of views) receive(next);
    },
    notify() {
      for (const f of [...channels]) f();
    },
    removeChoice(pubkey: string) {
      selectable.delete(pubkey);
      for (const f of choiceListeners) f();
    },
    disconnect() {
      connection = { ...connection, status: "disconnected" } as RelaySnapshot;
      for (const f of connections) f();
    },
    local(phase: HuddleSnapshot["phase"]) {
      localCall = {
        phase,
        id: "desktop",
        room,
        destination: {
          scope: "scope",
          viewer: owner,
          relayUrl: "https://example.org",
          channelId: parent,
          channelName: chat.name,
        },
        muted: false,
        participants: phase === "connected" ? [owner, peer] : [],
      };
      for (const f of local) f();
    },
    audio(sender: string) {
      receive?.({ type: "audio", peer: sender, samples: [0] });
    },
    now,
    stop,
  };
}
it.each(["dm", "solo"] as const)(
  "seats only the invited Codex agent for a phone call in a %s, and stops on leave",
  async (type) => {
    const f = fixture(type);
    expect(f.bridge.open).not.toHaveBeenCalled();
    f.emit(48101);
    await vi.waitFor(() => expect(f.voice).toHaveBeenCalledOnce());
    expect(f.bridge.open).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ channelId: parent, viewer: owner }),
      room,
      expect.any(Function),
      peer,
    );
    f.audio("stranger");
    f.audio(owner);
    expect(f.input).toHaveBeenCalledExactlyOnceWith([0]);
    f.emit(48102, authority, f.now + 1);
    await vi.waitFor(() => expect(f.close).toHaveBeenCalledOnce());
  },
);

it("seats the Solo agent again when the desktop leaves and the phone stays", async () => {
  const f = fixture("solo");
  f.local("connected");
  await vi.waitFor(() => expect(f.voice).toHaveBeenCalledOnce());
  f.emit(48101, authority, f.now, owner, "desktop");
  f.emit(48101, authority, f.now, owner, "phone");
  f.local("leaving");
  f.emit(48102, authority, f.now, owner, "desktop");
  f.local("idle");
  await vi.waitFor(() => expect(f.voice).toHaveBeenCalledTimes(2));
  expect(f.close).toHaveBeenCalledOnce();
  f.audio(owner);
  expect(f.input).toHaveBeenCalledExactlyOnceWith([0]);
  f.removeChoice(peer);
  await vi.waitFor(() => expect(f.close).toHaveBeenCalledTimes(2));
  expect(f.bridge.open).toHaveBeenCalledTimes(2);
});

it("keeps the invited Solo agent seated when another eligible agent joins", async () => {
  const f = fixture("solo");
  f.emit(48101);
  await vi.waitFor(() => expect(f.voice).toHaveBeenCalledOnce());
  f.backing.members.push(otherPeer);
  f.notify();
  f.audio(owner);
  expect(f.input).toHaveBeenCalledExactlyOnceWith([0]);
  expect(f.bridge.open).toHaveBeenCalledOnce();
  f.emit(48102);
  await vi.waitFor(() => expect(f.close).toHaveBeenCalledOnce());

  // The runtime inventory can arrive in either order on a new call.
  f.running.reverse();
  f.emit(48101, authority, f.now + 1, owner, "new-phone");
  await vi.waitFor(() =>
    expect(f.bridge.open).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ channelId: parent }),
      room,
      expect.any(Function),
      otherPeer,
    ),
  );
});

it.each([
  "forged",
  "other-owner",
  "not-in-room",
  "wrong-parent",
  "protected",
  "unsupported",
  "archived-solo",
  "former-solo-member",
  "out-of-parent",
])("does not seat %s", async (reason) => {
  const f = fixture(reason === "other-owner" ? "dm" : "solo");
  if (reason === "not-in-room") f.backing.members = [owner];
  if (reason === "wrong-parent") f.backing.parentChannelId = "other";
  if (reason === "protected") Object.assign(f.agent, { protection: {} });
  if (reason === "unsupported")
    Object.assign(f.agent, { type: "buzz.claude/claude" });
  if (reason === "archived-solo") f.chat.archived = true;
  if (reason === "former-solo-member") f.chat.viewerMembership.joined = false;
  if (reason === "out-of-parent") f.chat.members = [owner, otherPeer];
  if (reason === "protected" || reason === "unsupported")
    f.chat.members = [owner, peer];
  f.notify();
  f.emit(
    48101,
    reason === "forged" ? owner : authority,
    f.now,
    reason === "other-owner" ? peer : owner,
  );
  if (["not-in-room", "wrong-parent", "out-of-parent"].includes(reason)) {
    await vi.waitFor(() =>
      expect(f.resolve.mock.settledResults[0]?.type).toBe("fulfilled"),
    );
  } else expect(f.remote.snapshot().phase).toBe("idle");
  expect(f.voice).not.toHaveBeenCalled();
  await f.stop();
});
it("tears down on community disconnection", async () => {
  const f = fixture();
  f.emit(48101);
  await vi.waitFor(() => expect(f.voice).toHaveBeenCalledOnce());
  f.disconnect();
  await vi.waitFor(() => expect(f.close).toHaveBeenCalledOnce());
});
it("does not race the local connection while it is opening", async () => {
  const f = fixture();
  f.local("connecting");
  f.emit(48101);
  await f.stop();
  expect(f.voice).not.toHaveBeenCalled();
});

it("keeps voice while another owner device leaves, and accepts a same-second rejoin", async () => {
  const f = fixture();
  f.emit(48101);
  await vi.waitFor(() => expect(f.voice).toHaveBeenCalledOnce());
  f.emit(48101, authority, f.now, owner, "tablet");
  f.emit(48102, authority, f.now, owner, "phone");
  expect(f.remote.snapshot().phase).toBe("connected");
  expect(f.close).not.toHaveBeenCalled();
  f.emit(48102, authority, f.now, owner, "tablet");
  await vi.waitFor(() => expect(f.close).toHaveBeenCalledOnce());
  f.emit(48101, authority, f.now, owner, "new-phone");
  await vi.waitFor(() => expect(f.voice).toHaveBeenCalledTimes(2));
});
it.each([
  ["2", "1"],
  [
    "22222222-2222-4222-8222-222222222222",
    "11111111-1111-4111-8111-111111111111",
  ],
])(
  "ignores delayed departures from an older relay generation %s",
  async (current, previous) => {
    const f = fixture();
    f.emit(48101, authority, f.now, owner, "new", current);
    await vi.waitFor(() => expect(f.voice).toHaveBeenCalledOnce());
    f.emit(48102, authority, f.now + 1, owner, "old", previous);
    expect(f.close).not.toHaveBeenCalled();
    expect(f.remote.snapshot().phase).toBe("connected");
  },
);
it("rechecks a near-future start when the phone clock is ahead", async () => {
  vi.useFakeTimers();
  const f = fixture();
  vi.setSystemTime((f.now - 3) * 1000);
  f.emit(48101, authority, f.now - 2);
  expect(f.remote.snapshot().phase).toBe("idle");
  await vi.advanceTimersByTimeAsync(1100);
  expect(f.remote.snapshot().phase).toBe("connected");
  await f.stop();
  vi.useRealTimers();
});

it("checks each channel once per change instead of searching the list again", async () => {
  const f = fixture();
  for (let index = 0; index < 100; index++)
    f.others.push({ id: `other-${index}`, name: `Other ${index}` });
  f.list.mockClear();
  f.notify();
  expect(f.list.mock.calls.length).toBeLessThan(10);
});

it("keeps a live Solo seat when the parent list changes after call evidence ages out of the shared cache", async () => {
  const f = fixture("solo");
  f.emit(48101);
  await vi.waitFor(() => expect(f.voice).toHaveBeenCalledOnce());
  f.evictRecent();
  f.others.push({
    id: "00000000-0000-4000-8000-000000000003",
    name: "New Solo",
    channelType: "solo",
    members: [owner, peer],
  });
  f.notify();
  f.audio(owner);
  expect(f.input).toHaveBeenCalledExactlyOnceWith([0]);
  expect(f.bridge.open).toHaveBeenCalledOnce();
  f.emit(48102);
  await vi.waitFor(() => expect(f.close).toHaveBeenCalledOnce());
});
