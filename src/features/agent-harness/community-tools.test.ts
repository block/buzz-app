import { expect, it, vi } from "vitest";
import { appClient } from "../../buzz-mcp/app-client";
import { memoryVersion } from "../../buzz-mcp/memory-write";
import { callTool } from "../../buzz-mcp/tools";
import {
  createAgentMemories,
  type MemoryListing,
  type MemoryReader,
} from "../agents/memory";
import { ownerReads } from "../agents/reads";
import type { AgentHandle } from "../agents/service";
import type { ReadFilter } from "../relay/events";
import type { RelayData } from "../relay/service";
import { createRelaySession } from "../relay/session";
import { keypair, scriptedTransport, signed } from "../relay/testing";
import { CommunityTools } from "./community-tools";

const self = "c".repeat(64);
const owner = "a".repeat(64);

/** A harness's client over the session's real memory reads. */
function setup(host: Parameters<typeof createAgentMemories>[0]) {
  const agentMemories = createAgentMemories(host, owner, () => true).capability;
  // One session, as a connected community keeps, so its reads can be shared.
  const session = { agentMemories };
  const relay = {
    snapshot: () => ({ status: "ready", session }),
  } as unknown as RelayData;
  const community = new CommunityTools(() => ownerReads(relay, self));
  const remember = vi.fn<AgentHandle["remember"]>();
  const client = appClient(
    { pubkey: self, remember } as unknown as AgentHandle,
    { read: vi.fn(), ...community.options(self) },
  );
  return { client, remember, agentMemories };
}

/** AbortSignal.timeout runs on real time; puts it on the fake clock. */
function fakeClock() {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(
      () => controller.abort(new DOMException("", "TimeoutError")),
      ms,
    );
    return controller.signal;
  });
}

it.each([
  ["a slow native read", 0],
  // Other agents' listings hold every place for 19 seconds first.
  ["a read that waited its turn", 19_000],
])("gives a tool the partial listing %s answers", async (_, waits) => {
  fakeClock();
  try {
    // It pages until its deadline and answers partial at 9.5 seconds.
    const answer: MemoryListing = {
      entries: [
        { slug: "mem/a", body: "a", eventId: "e".repeat(64), createdAt: 1 },
      ],
      partial: true,
    };
    const { client, agentMemories } = setup(
      (agent) =>
        new Promise((done) =>
          setTimeout(done, agent === self ? 9_500 : waits, answer),
        ),
    );
    if (waits)
      for (const other of ["1", "2"])
        void agentMemories
          .read(other.repeat(64), new AbortController().signal)
          .catch(() => {});
    const reply = callTool(client, {}, "mem_get", {});
    await vi.advanceTimersByTimeAsync(waits + 9_500);
    await expect(reply).resolves.toMatch(
      /^mem\/a .*\nThis list is incomplete: some memory could not be read\.$/,
    );
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it("dates a recreated memory entry after the tombstone the native read reports", async () => {
  const { client, remember } = setup(async () => ({
    entries: [],
    deleted: [{ slug: "mem/gone", createdAt: 4_000_000_001 }],
    partial: false,
  }));
  await expect(
    callTool(client, {}, "mem_set", { slug: "gone", text: "back" }),
  ).resolves.toMatch(/^saved; version /);
  expect(remember).toHaveBeenCalledWith("mem/gone", "back", 4_000_000_001);
});

it("reads a memory entry from the relay's writer before and after saving it", async () => {
  const host = vi.fn<MemoryReader>(async () => ({
    entries: [],
    partial: false,
  }));
  const { client, remember } = setup(host);
  await callTool(client, {}, "mem_set", { slug: "new", text: "note" });
  expect(remember).toHaveBeenCalled();
  expect(host.mock.calls.map(([, , slug, , strong]) => [slug, strong])).toEqual(
    [
      ["mem/new", true],
      ["mem/new", true],
    ],
  );
});

it("reads a failed save afresh, not from a read begun before it", async () => {
  const entry = (body: string): MemoryListing => ({
    entries: [{ slug: "mem/n", body, eventId: "e".repeat(64), createdAt: 1 }],
    partial: false,
  });
  let stored = entry("old");
  let release = () => {};
  const { client, remember } = setup(
    async (_agent, _signal, _slug, _, strong) => {
      if (strong) return stored;
      const seen = stored;
      // The first plain read is still out when the save fails.
      if (seen.entries[0]?.body === "old")
        await new Promise<void>((done) => (release = done));
      return seen;
    },
  );
  const get = () => callTool(client, {}, "mem_get", { slug: "n" });
  const before = get();
  // It was stored, but the reply was lost.
  remember.mockImplementationOnce(async () => {
    stored = entry("new");
    throw new Error("unconfirmed");
  });
  await expect(
    callTool(client, {}, "mem_set", {
      slug: "n",
      text: "new",
      expected: await memoryVersion("old"),
    }),
  ).rejects.toThrow("mem/n may or may not have been saved");
  // Answered while the earlier read is still out, so it did not share it.
  await expect(get()).resolves.toMatch(/new$/);
  release();
  await expect(before).resolves.toMatch(/old$/);
});

it("checks a save against what is stored, not against an earlier save's read", async () => {
  fakeClock();
  try {
    let stored = "old";
    let checks = 0;
    let release = () => {};
    const { client, remember } = setup(async () => {
      const seen = stored;
      // The read after the first save is slow to answer.
      if (++checks === 2) await new Promise<void>((done) => (release = done));
      return {
        entries: [
          { slug: "mem/n", body: seen, eventId: "e".repeat(64), createdAt: 1 },
        ],
        partial: false,
      };
    });
    const set = async (text: string, over: string) =>
      callTool(client, {}, "mem_set", {
        slug: "n",
        text,
        expected: await memoryVersion(over),
      });
    remember.mockImplementation(async (_slug, body) => {
      stored = body ?? "";
      // The client only waits for the save; it never reads the event.
      return {} as Awaited<ReturnType<AgentHandle["remember"]>>;
    });
    const first = set("mine", "old");
    await vi.waitFor(() => expect(checks).toBe(2));
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(first).resolves.toMatch(/^saved; version /);
    stored = "the owner's edit";
    // Answered while the slow read is still out, so it did not share it.
    await expect(set("again", "mine")).rejects.toThrow(
      "mem/n changed since version",
    );
    expect(stored).toBe("the owner's edit");
    release();
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it("shares the session's conditional archive cache across harness tool calls", async () => {
  const viewerKey = keypair();
  const relayKey = keypair();
  const alice = keypair();
  const bob = keypair();
  const archiveSnapshot = signed(relayKey, {
    kind: 13535,
    created_at: 42,
    content: "",
    tags: [["-"], ["p", bob.pubkey]],
  });
  const archiveFilters: (readonly ReadFilter[])[] = [];
  const wire = scriptedTransport(viewerKey.pubkey, relayKey.pubkey);
  const owner = createRelaySession({
    ...wire.transport,
    archiveAuthority: relayKey.pubkey,
    query: async (filters) => {
      if (filters.some((f) => f.kinds?.includes(13535))) {
        archiveFilters.push(filters);
        const since = filters[0]?.since;
        return since !== undefined && archiveSnapshot.created_at < since
          ? []
          : [archiveSnapshot];
      }
      return [];
    },
  });
  try {
    const relay = {
      snapshot: () => ({ status: "ready", session: owner.session }),
    } as unknown as RelayData;
    const community = new CommunityTools(() => ownerReads(relay, self));
    const query = vi.fn(async () => []);
    const searchProfiles = vi.fn(async () => [
      {
        id: "1".repeat(64),
        pubkey: alice.pubkey,
        kind: 0,
        created_at: 1,
        tags: [],
        content: JSON.stringify({ name: "Alice" }),
        sig: "0".repeat(128),
      },
      {
        id: "2".repeat(64),
        pubkey: bob.pubkey,
        kind: 0,
        created_at: 1,
        tags: [],
        content: JSON.stringify({ name: "Alba" }),
        sig: "0".repeat(128),
      },
    ]);
    const agent = {
      pubkey: self,
      query,
      searchProfiles,
      verifiedProfileAuthority: () => Promise.resolve(null),
    } as unknown as AgentHandle;

    for (let i = 0; i < 3; i++) {
      const client = appClient(agent, {
        read: vi.fn(),
        ...community.options(self),
      });
      expect(await callTool(client, {}, "users", { q: "al" })).toBe(
        `${alice.pubkey} "Alice"`,
      );
    }

    expect(archiveFilters).toEqual([
      [{ kinds: [13535], authors: [relayKey.pubkey], limit: 1 }],
      [{ kinds: [13535], authors: [relayKey.pubkey], since: 43, limit: 1 }],
      [{ kinds: [13535], authors: [relayKey.pubkey], since: 43, limit: 1 }],
    ]);
    expect(query).not.toHaveBeenCalled();
  } finally {
    owner.dispose();
  }
});
