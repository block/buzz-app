import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import type { LiveCallbacks } from "./live";
import { createRelaySession } from "./session";
import {
  bounds,
  keypair,
  profile,
  roster,
  scriptedTransport,
  signed,
} from "./testing";

const relay = keypair(),
  viewer = keypair(),
  alice = keypair(),
  joiner = keypair();

beforeEach(() => {
  // Half of the 2 s window, so the read is due at 1000 ms.
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const joined = (channel: string, created_at = 1001) =>
  signed(relay, {
    kind: 40099,
    content: JSON.stringify({
      type: "member_joined",
      actor: alice.pubkey,
      target: joiner.pubkey,
    }),
    created_at,
    tags: [["h", channel]],
  });

async function open() {
  const scripted = scriptedTransport(viewer.pubkey, relay.pubkey, {
    statuses: true,
  });
  let live!: LiveCallbacks;
  const store = createRelaySession({
    ...scripted.transport,
    subscribe(callbacks) {
      live = callbacks;
      return { update() {}, retry() {}, dispose() {} };
    },
  });
  const queries = store.session.channels;
  live.receive([
    roster(relay, "c", [viewer.pubkey]),
    roster(relay, "d", [viewer.pubkey]),
  ]);
  const show = async (channel: string) => {
    queries.ensure(channel);
    scripted
      .next()
      .respond([
        bounds(relay, channel, "head", { has_more: false, next_cursor: null }),
      ]);
    await vi.advanceTimersByTimeAsync(0);
  };
  const reads = () =>
    scripted.pending.map((read) => ({
      kind: read.filters[0]?.kinds?.[0],
      authors: [...(read.filters[0]?.authors ?? [])].sort(),
    }));
  return { store, scripted, live, show, reads };
}

it.each(["mounted", "retained"])(
  "a live member_joined reads the joiner's profile and status once, after the jitter, for a %s channel",
  async (kind) => {
    const { store, live, show, reads, scripted } = await open();
    await show("c");
    // The retained channel's window outlives the view that moved on.
    if (kind === "retained") await show("d");
    expect(reads()).toEqual([]);
    live.receive([joined("c")]);
    // A row that mounts for the joiner meanwhile reads nothing of its own.
    store.session.statuses?.watch([joiner.pubkey]);
    await vi.advanceTimersByTimeAsync(999);
    expect(reads()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    const both = [alice.pubkey, joiner.pubkey].sort();
    // The reader runs one background read at a time: the status read follows.
    expect(reads()).toEqual([{ kind: 0, authors: both }]);
    scripted.next().respond([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toEqual([{ kind: 30315, authors: both }]);
    scripted.next().respond([]);
    // Later events for the same people join the read that is done: none more.
    live.receive([joined("c", 1002)]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(reads().map((read) => read.kind)).not.toContain(0);
    store.dispose();
  },
);

it("a user-driven read of an identity waiting out the jitter starts at once, and the timer reads nothing more", async () => {
  const { store, live, show, reads, scripted } = await open();
  await show("c");
  live.receive([joined("c")]);
  await vi.advanceTimersByTimeAsync(10);
  expect(reads()).toEqual([]);
  // A profile card opens for the joiner.
  const opening = store.session.profiles.ensure([joiner.pubkey], "foreground");
  await vi.advanceTimersByTimeAsync(0);
  expect(reads().map((read) => read.kind)).toEqual([0]);
  scripted.next().respond([]);
  await vi.advanceTimersByTimeAsync(0);
  expect(reads().map((read) => read.kind)).toEqual([30315]);
  scripted.next().respond([]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(reads()).toEqual([]);
  store.dispose();
  await opening.catch(() => {});
});

it("disposing during the jitter reads nothing and leaves no timers", async () => {
  const { store, live, show, reads } = await open();
  await show("c");
  live.receive([joined("c")]);
  store.session.statuses?.watch([joiner.pubkey]);
  await vi.advanceTimersByTimeAsync(500);
  store.dispose();
  await vi.advanceTimersByTimeAsync(5000);
  expect(reads()).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

it("a live message from an uncached author names them after the jitter", async () => {
  const { store, live, show, reads, scripted } = await open();
  await show("c");
  live.receive([
    signed(alice, {
      kind: 9,
      content: "hi",
      created_at: 1001,
      tags: [["h", "c"]],
    }),
  ]);
  await vi.advanceTimersByTimeAsync(999);
  expect(reads()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  const profileRead = scripted.pending.find(
    (read) => read.filters[0]?.kinds?.[0] === 0,
  );
  assert(profileRead);
  profileRead.respond([profile(alice, { name: "Alice" })]);
  await vi.advanceTimersByTimeAsync(0);
  expect(store.session.profiles.snapshot().get(alice.pubkey)?.name).toBe(
    "Alice",
  );
  store.dispose();
});
