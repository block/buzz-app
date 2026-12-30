import { expect, it, vi } from "vitest";
import {
  firstAgentRollout,
  subscribeFirstAgentRollout,
} from "./first-agent-rollout";
import type { RegisteredAgentType } from "./types";

function source() {
  let rollout = false;
  const providerListeners = new Set<() => void>();
  const agentListeners = new Set<() => void>();
  const hosted = {
    key: "test/hosted",
    title: "Hosted",
    provider: {
      snapshot: () => ({ readiness: "ready" }),
      subscribe: (listener: () => void) => {
        providerListeners.add(listener);
        return () => providerListeners.delete(listener);
      },
    },
    remote: { welcome: { rollout: () => rollout } },
  } as unknown as RegisteredAgentType;
  const local = { key: "test/local", title: "Local" } as RegisteredAgentType;
  let types: readonly RegisteredAgentType[] = [local];
  return {
    agents: {
      types: () => types,
      subscribe: (listener: () => void) => {
        agentListeners.add(listener);
        return () => agentListeners.delete(listener);
      },
    },
    register() {
      types = [local, hosted];
      for (const listener of agentListeners) listener();
    },
    setRollout(next: boolean) {
      rollout = next;
      for (const listener of providerListeners) listener();
    },
    providerListeners,
  };
}

it("is off until a registered provider has the account in the rollout, and follows it", () => {
  const f = source();
  const changed = vi.fn();
  const stop = subscribeFirstAgentRollout(f.agents, changed);
  expect(firstAgentRollout(f.agents)).toBe(false);
  f.register();
  expect(firstAgentRollout(f.agents)).toBe(false);
  f.setRollout(true);
  expect(firstAgentRollout(f.agents)).toBe(true);
  expect(changed).toHaveBeenCalledTimes(2);
  f.setRollout(false);
  expect(firstAgentRollout(f.agents)).toBe(false);
  stop();
  expect(f.providerListeners.size).toBe(0);
});
