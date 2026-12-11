import { describe, expect, it, vi } from "vitest";
import { agentBridgeClient, serveAgentBridge } from "./agent-bridge";
import type { LocalAgents, LocalAgentsSnapshot } from "../agents/local";
import type { LocalAgentSource, LocalWork } from "../agents/local-activity";

const work = {
  scope: "s",
  agent: "a",
  channelId: "c",
  messageId: "m",
  threadRootId: "m",
  state: "working",
  startedAt: 1,
} as unknown as LocalWork;

function mainSide() {
  let snapshot: LocalAgentsSnapshot = { status: "loading", agents: [] };
  let items: readonly LocalWork[] = [];
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const agents: LocalAgents = {
    snapshot: () => snapshot,
    subscribe,
    refresh: vi.fn(async () => {}),
  };
  const activity: LocalAgentSource = {
    work: () => items,
    subscribeWork: subscribe,
    interrupt: vi.fn(async () => {}),
    retry: vi.fn(),
  };
  return {
    agents,
    activity,
    set(next: { snapshot?: LocalAgentsSnapshot; items?: LocalWork[] }) {
      snapshot = next.snapshot ?? snapshot;
      items = next.items ?? items;
      notify();
    },
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("agent bridge", () => {
  it("shows main's agents and live work in the side window", async () => {
    const main = mainSide();
    const stop = serveAgentBridge(main.agents, main.activity);
    const client = agentBridgeClient();
    const seen = vi.fn();
    client.activity.subscribeWork(seen);
    main.set({
      snapshot: {
        status: "ready",
        agents: [{ pubkey: "a", name: "Pip", relayUrl: "r", owner: "o" }],
      },
      items: [work],
    });
    await settled();
    expect(client.agents.snapshot().agents.map((agent) => agent.name)).toEqual([
      "Pip",
    ]);
    expect(client.activity.work()).toEqual([work]);
    expect(seen).toHaveBeenCalled();
    stop();
  });

  it("asks main to stop and retry a request", async () => {
    const main = mainSide();
    const stop = serveAgentBridge(main.agents, main.activity);
    const client = agentBridgeClient();
    await client.activity.interrupt?.(work);
    expect(main.activity.interrupt).toHaveBeenCalledWith({
      scope: "s",
      agent: "a",
      messageId: "m",
    });
    client.activity.retry?.(work);
    await settled();
    expect(main.activity.retry).toHaveBeenCalled();
    stop();
  });
});
