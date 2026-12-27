import { expect, it, vi } from "vitest";
import { appClient } from "../../buzz-mcp/app-client";
import { callTool } from "../../buzz-mcp/tools";
import { createAgentMemories, type MemoryReader } from "../agents/memory";
import { ownerReads } from "../agents/reads";
import type { AgentHandle } from "../agents/service";
import type { RelayData } from "../relay/service";
import { CommunityTools } from "./community-tools";

const self = "c".repeat(64);
const owner = "a".repeat(64);

/** A harness's client over the session's real serialized memory reads. */
function setup(host: Parameters<typeof createAgentMemories>[0]) {
  const agentMemories = createAgentMemories(host, owner, () => true).capability;
  const relay = {
    snapshot: () => ({ status: "ready", session: { agentMemories } }),
  } as unknown as RelayData;
  const community = new CommunityTools(() => ownerReads(relay, self));
  const remember = vi.fn<AgentHandle["remember"]>();
  const client = appClient(
    { pubkey: self, remember } as unknown as AgentHandle,
    { read: vi.fn(), ...community.options(self) },
  );
  return { client, remember };
}

it("gives a tool the partial listing a slow native read answers", async () => {
  vi.useFakeTimers();
  // AbortSignal.timeout runs on real time; put it on the fake clock.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(
      () => controller.abort(new DOMException("", "TimeoutError")),
      ms,
    );
    return controller.signal;
  });
  try {
    // It pages until its deadline and answers partial at 9.5 seconds.
    const { client } = setup(
      () =>
        new Promise((done) =>
          setTimeout(
            () =>
              done({
                entries: [
                  {
                    slug: "mem/a",
                    body: "a",
                    eventId: "e".repeat(64),
                    createdAt: 1,
                  },
                ],
                partial: true,
              }),
            9_500,
          ),
        ),
    );
    const reply = callTool(client, {}, "mem_get", {});
    await vi.advanceTimersByTimeAsync(9_500);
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
