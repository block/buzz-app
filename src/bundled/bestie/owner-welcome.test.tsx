// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { RelaySession } from "../../features/relay/session";
import { readView } from "../../shared/view-state";
import type { OwnerWelcome } from "./owner-welcome";

const scope = "https://test.example:viewer";
const first = "b".repeat(64);
const winner = "c".repeat(64);
const other = "e".repeat(64);
const firstDM = "11111111-1111-4111-8111-111111111111";
const winnerDM = "22222222-2222-4222-8222-222222222222";

let relay: { agent: string | null | undefined };
let inventory: () => Promise<void>;

const account = {
  read: async () => relay.agent,
  write: async (agent: string | null) => {
    relay.agent = agent;
  },
};

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

/** A new process: every module starts again, and only storage and the
 * account's relay record remain. */
async function boot() {
  vi.resetModules();
  const [welcome, solo, saved, chat, { AdoptExistingAgent }] =
    await Promise.all([
      import("./owner-welcome"),
      import("../../features/solo/default-agent"),
      import("./FirstAgentWelcome"),
      import("./chat"),
      import("../../features/agents/adopt-existing-agent"),
    ]);
  const session = {
    viewer: "viewer",
    mainAgent: account,
    agentChoices: {
      refresh: () => inventory(),
      snapshot: () => ({
        selectable: [first, winner, other].map((pubkey) => ({ pubkey })),
      }),
    },
    channels: { list: () => ({ channels: [] }) },
  } as unknown as RelaySession;
  const enqueue = vi.fn<OwnerWelcome["enqueue"]>();
  const run = async () => {
    const bestie = solo.savedAgentStore(session, scope);
    const stop = bestie.subscribe(() => {});
    await waitFor(() =>
      expect(bestie.snapshot()).toBe(relay.agent ?? undefined),
    );
    stop();
    return renderHook(() =>
      welcome.useOwnerWelcome({
        session,
        scope,
        community: "https://test.example",
        agent: first,
        channel: firstDM,
        welcome: { claim: vi.fn(), enqueue },
      }),
    );
  };
  const choose = (agent: string) =>
    act(() => solo.chooseDefaultAgent(session, scope, agent));
  const clear = () => act(() => solo.clearDefaultAgent(session, scope));
  return { enqueue, run, choose, clear, saved, chat, AdoptExistingAgent };
}

const failProtectionWrites = () => {
  const set = Storage.prototype.setItem;
  return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key.includes("bestie-welcome-")) throw new Error("full");
    return set.call(this, key, value);
  });
};

/** A first agent made the Bestie, whose welcome request never got an answer
 * before the process ended. */
async function firstRun(
  change?: (p: Awaited<ReturnType<typeof boot>>) => Promise<void>,
) {
  relay = { agent: undefined };
  inventory = async () => {};
  const p = await boot();
  p.saved.rememberFirstAgent(scope, first);
  await p.choose(first);
  let fail!: (reason: unknown) => void;
  p.enqueue.mockImplementation(
    () => new Promise((_, reject) => (fail = reject)),
  );
  const view = await p.run();
  await waitFor(() => expect(p.enqueue).toHaveBeenCalledOnce());
  await change?.(p);
  await act(async () => fail(new Error("offline")));
  await act(async () => new Promise((r) => setTimeout(r, 20)));
  view.unmount();
}

const named = {
  agent: winner,
  channel: winnerDM,
  state: "sent",
};

describe("a welcome whose provider names another agent", () => {
  it("greets and settles, and leaves the saved Bestie alone", async () => {
    await firstRun();

    const p = await boot();
    p.enqueue.mockResolvedValue(named);
    await p.run();
    await waitFor(() =>
      expect(p.chat.welcomedChat(scope, winner)).toBe(winnerDM),
    );
    expect(relay.agent).toBe(first);
    expect(p.enqueue).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "chose another agent and back, with nothing saved about it",
      async (p: Awaited<ReturnType<typeof boot>>) => {
        failProtectionWrites();
        await p.choose(other);
        await p.choose(first);
      },
    ],
    [
      "chose the same agent",
      async (p: Awaited<ReturnType<typeof boot>>) => {
        await p.choose(first);
      },
    ],
  ])("leaves it alone after a restart when the owner %s", async (_, choice) => {
    await firstRun(choice);
    vi.restoreAllMocks();

    const p = await boot();
    p.enqueue.mockResolvedValue(named);
    await p.run();
    await waitFor(() =>
      expect(p.chat.welcomedChat(scope, winner)).toBe(winnerDM),
    );
    expect(relay.agent).toBe(first);
  });

  it("leaves a choice made while the inventory was read", async () => {
    await firstRun();

    const p = await boot();
    inventory = async () => {
      await p.choose(other);
    };
    p.enqueue.mockResolvedValue(named);
    await p.run();
    await waitFor(() =>
      expect(p.chat.welcomedChat(scope, winner)).toBe(winnerDM),
    );
    expect(relay.agent).toBe(other);
  });

  it("leaves a removed Bestie removed", async () => {
    await firstRun();

    const p = await boot();
    await p.run();
    await p.clear();
    p.enqueue.mockResolvedValue(named);
    await p.run();
    await waitFor(() =>
      expect(p.chat.welcomedChat(scope, winner)).toBe(winnerDM),
    );
    expect(relay.agent).toBeNull();
  });

  it("can still be chosen by the owner afterwards", async () => {
    await firstRun();

    const p = await boot();
    p.enqueue.mockResolvedValue(named);
    await p.run();
    await waitFor(() =>
      expect(p.chat.welcomedChat(scope, winner)).toBe(winnerDM),
    );
    await p.choose(winner);
    expect(relay.agent).toBe(winner);
  });
});

describe("a welcome whose provider names an agent it hasn't greeted", () => {
  const greets = (agent: string) =>
    readView(scope, `bestie-provider-welcome.v1:${agent}`, false);

  it("keeps the original's retry markers until the replacement's are saved, then retires them", async () => {
    await firstRun();
    expect(greets(first)).toBe(true);

    const p = await boot();
    const set = Storage.prototype.setItem;
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key.includes("bestie-") && key.includes(winner))
          throw new Error("full");
        return set.call(this, key, value);
      });
    p.enqueue.mockRejectedValue(new p.AdoptExistingAgent(winner));
    const view = await p.run();
    await waitFor(() => expect(p.enqueue).toHaveBeenCalledOnce());
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(greets(first)).toBe(true);
    expect(greets(winner)).toBe(false);

    full.mockRestore();
    view.unmount();
    await p.run();
    await waitFor(() => expect(greets(winner)).toBe(true));
    expect(greets(first)).toBe(false);
    expect(p.enqueue).toHaveBeenCalledTimes(2);
    expect(relay.agent).toBe(first);
  });
});

describe("a welcome its own agent greets", () => {
  it("settles with the saved Bestie kept", async () => {
    await firstRun();

    const p = await boot();
    p.enqueue.mockResolvedValue({
      agent: first,
      channel: firstDM,
      state: "sent",
    });
    await p.run();
    await waitFor(() =>
      expect(p.chat.welcomedChat(scope, first)).toBe(firstDM),
    );
    expect(relay.agent).toBe(first);
  });
});
