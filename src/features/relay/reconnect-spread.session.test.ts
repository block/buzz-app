import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRelaySession } from "./session";
import type { LiveCallbacks } from "./live";
import { keypair, metadata, roster, scriptedTransport } from "./testing";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("spreads the roster read a gap owes over the restart window, and a drop before it runs leaves it owed", async () => {
  const relay = keypair(),
    viewer = keypair();
  const wire = scriptedTransport(viewer.pubkey, relay.pubkey);
  let live!: LiveCallbacks;
  const owner = createRelaySession(
    {
      ...wire.transport,
      subscribe(callbacks) {
        live = callbacks;
        return { update() {}, retry() {}, dispose() {} };
      },
    },
    { random: () => 0.5 },
  );
  const channel = [
    roster(relay, "c", [viewer.pubkey]),
    metadata(relay, "c", "C"),
  ];
  const rosterReads = () =>
    wire.pending.filter((entry) =>
      entry.filters.some(
        (filter) => filter.kinds?.includes(39002) && !filter["#d"],
      ),
    );
  /** Answers reads until the wire is quiet, so the roster pass settles. */
  const answer = async () => {
    for (let quiet = 0; quiet < 3; ) {
      await vi.advanceTimersByTimeAsync(0);
      if (!wire.pending.length) quiet++;
      else quiet = 0;
      for (const entry of wire.pending.splice(0)) entry.respond(channel);
    }
  };
  const connect = (continuous: boolean) => {
    live.state({ status: "connected", routes: [] });
    live.established(undefined, { route: "profiles", continuous });
    live.established(undefined, { route: "membership", continuous });
  };
  const drop = () => live.state({ status: "retrying", routes: [] });
  try {
    owner.session.channels.ensureList();
    await answer();
    // The first connection has no fleet behind it: its roster read is at once.
    connect(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(rosterReads()).toHaveLength(1);
    await answer();

    // A reconnect whose replay was cut reads after a random part of 10 s.
    drop();
    connect(false);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(rosterReads()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5);
    expect(rosterReads()).toHaveLength(1);
    await answer();

    // Dropped again before it ran: the roster is not read while down.
    drop();
    connect(false);
    await vi.advanceTimersByTimeAsync(1_000);
    drop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(rosterReads()).toHaveLength(0);
    // The next connection's replay may be continuous from the one that never
    // read, yet the roster read is still owed, and is spread again.
    connect(true);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(rosterReads()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5);
    expect(rosterReads()).toHaveLength(1);
    await answer();

    // Owed no more: a continuous resume reads no roster at all.
    drop();
    connect(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(rosterReads()).toHaveLength(0);
  } finally {
    owner.dispose();
  }
});
