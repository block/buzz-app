// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { Agents } from "../../../features/agents/service";
import type {
  NewAgent,
  RegisteredAgentType,
} from "../../../features/agents/types";
import type { RelaySession } from "../../../features/relay/session";
import { readView, writeView } from "../../../shared/view-state";
import { createNavigationController } from "../../../features/navigation/controller";
import {
  createMemoryHistory,
  homeTarget,
} from "../../../features/navigation/history";
import type { RelayData } from "../../../features/relay/service";
import {
  DEFAULT_HOLD_MS,
  defaultHeldUntil,
  freshJoinsHeld,
  holdDefaultChannel,
} from "../../../features/channels/default-hold";
import { firstDm, firstDmKey } from "../../../features/agents/first-dm";
import { recordCoveredJoin } from "../../../features/communities/covered-join";
import { setUpFirstDm, startFirstDm } from "./first-dm";
import { SetupStopped } from "./instructions";

afterEach(() => localStorage.clear());

const viewer = "a".repeat(64);
const agent = "b".repeat(64);
const other = "c".repeat(64);
const scope = `https://test.example:${viewer}`;
const origin = "https://test.example";
const dm = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "auth0|new-account";
const SIGN_IN = "signup-session";
const SIGNUP = { account: ACCOUNT, signIn: SIGN_IN };
const signupKey = "onboarding-signup-join.v1";

/** A provider, account and relay where the first join is a new customer's,
 * the agent is made, the DM opens with the two of them, and the greeting
 * starts in the chat it is asked about. */
function fixture({
  members = [viewer, agent],
  channelType = "dm",
  instructions = "",
  created = async () => ({ pubkey: agent }),
  greetsIn,
  signup = async () => SIGNUP,
  host,
  readiness: initialReadiness = "ready",
  registered: initiallyRegistered = true,
  joinedUnder = SIGN_IN,
  at = scope,
  rollout = true,
}: {
  members?: readonly string[];
  channelType?: string;
  instructions?: string;
  created?: () => Promise<{ pubkey: string }>;
  greetsIn?: string;
  signup?: () => Promise<typeof SIGNUP | undefined>;
  /** The sign-in this device's fresh join of the community completed under,
   * or none for a community restored or joined otherwise. */
  joinedUnder?: string | null;
  /** The app's own navigation, instead of a stand-in. */
  host?: ReturnType<typeof createNavigationController>;
  readiness?: "ready" | "checking";
  registered?: boolean;
  /** Whether the agent's listing, which its instructions are reached
   * through, has loaded. */
  /** The account and community the session is ready in. */
  at?: string;
  /** Whether the provider has the account in the first-agent rollout. */
  rollout?: boolean;
} = {}) {
  if (joinedUnder) recordCoveredJoin(at, joinedUnder);
  let readiness = initialReadiness;
  const readinessListeners = new Set<() => void>();
  let inRollout = rollout;
  let held = instructions;
  let listed = true;
  const greet = vi.fn(
    async ({
      solo,
    }: {
      pubkey?: string;
      solo?: string;
    }): Promise<{
      status: string;
      agent?: string;
      solo?: string | undefined;
    }> => ({
      status: "started",
      agent,
      solo: greetsIn ?? solo,
    }),
  );
  const type = {
    key: "test/hosted",
    title: "Hosted",
    startingConfig: async () => ({ model: "default" }),
    provider: {
      snapshot: () => ({ readiness }),
      subscribe: (listener: () => void) => {
        readinessListeners.add(listener);
        return () => readinessListeners.delete(listener);
      },
    },
    remote: {
      welcome: { greet, signup: vi.fn(signup), rollout: () => inRollout },
    },
  } as unknown as RegisteredAgentType;
  const types = [type];
  const unregistered: typeof types = [];
  let registered = initiallyRegistered;
  const agentListeners = new Set<() => void>();
  // As the agents service does: the caller gets the key once the setup is
  // saved, and a failure after that leaves the agent unfinished or listed.
  let failure: "unfinished" | "listed" | undefined;
  let unfinished = false;
  const create = vi.fn(async (input: NewAgent) => {
    const { pubkey } = await created();
    await input.provisioned?.(pubkey);
    const failed = failure;
    failure = undefined;
    if (failed === "unfinished") {
      unfinished = true;
      throw new Error("Provider unreachable");
    }
    if (failed === "listed") throw new Error("Agent list unavailable");
    return { pubkey };
  });
  const agents = {
    create,
    find: (pubkey: string) =>
      pubkey === agent
        ? {
            key: agent,
            pubkey,
            type: "test/hosted",
            relay: origin,
            ...(unfinished ? { unfinished } : {}),
          }
        : undefined,
    finish: async () => {
      unfinished = false;
    },
    types: () => (registered ? types : unregistered),
    subscribe: (listener: () => void) => {
      agentListeners.add(listener);
      return () => agentListeners.delete(listener);
    },
    hostedInstructions: () =>
      listed
        ? {
            get: async () => held,
            set: async (text: string, base: string) => {
              if (held !== base) throw new Error("changed");
              held = text;
            },
          }
        : undefined,
  } as unknown as Agents;
  const open = vi.fn(async () => dm);
  const session = {
    viewer,
    directMessages: { open },
    channels: {
      resolve: async () => {},
      refreshRoster: async () => true,
      get: (id: string) =>
        id === dm ? { id, channelType, members, archived: false } : undefined,
    },
  } as unknown as RelaySession;
  let shown: { version: 1; kind: string; channelId?: string } = {
    version: 1,
    kind: "home",
  };
  // Each open starts a new attempt; resolving the one on screen keeps it.
  let attempt = 1;
  let failing = false;
  const navigation = {
    snapshot: () =>
      ({
        entry: { target: shown },
        attempt: { id: `attempt-${attempt}` },
      }) as never,
    open: vi.fn(async (target: typeof shown) => {
      attempt++;
      if (failing) {
        failing = false;
        return { status: "failed", reason: "unavailable" } as never;
      }
      shown = target;
      return { status: "opened" } as never;
    }),
  };
  const run = () =>
    setUpFirstDm({
      agents,
      type,
      session,
      scope: at,
      origin,
      navigation,
      visit: { id: "attempt-1" },
      signal: new AbortController().signal,
    });
  const lifetime = new AbortController();
  /** The app's driver, for a session ready in this community. */
  /** The app's driver, for a session ready in this community: by default
   * just after a fresh profile's join, which holds Messages' default. */
  const start = ({ fresh = true } = {}) => {
    if (fresh && !firstDm(at)) holdDefaultChannel(at, DEFAULT_HOLD_MS);
    return startFirstDm(
      {
        snapshot: () => ({
          status: "ready",
          scope: at,
          viewer,
          origin,
          session: { ...session, lifetimeSignal: lifetime.signal },
        }),
        subscribe: () => () => {},
      } as unknown as RelayData,
      agents,
      host?.navigation ?? navigation,
    );
  };
  return {
    run,
    start,
    greet,
    create,
    open,
    navigation,
    type,
    held: () => held,
    /** The agent's listing, through which its instructions are reached,
     * not read yet, as just after a restart. */
    unlist: () => {
      listed = false;
    },
    list: () => {
      listed = true;
    },
    /** The next creation fails after its agent was made: before its setup
     * finished, or after it was listed. */
    failNextCreate: (when: "unfinished" | "listed") => {
      failure = when;
    },
    unfinished: () => unfinished,
    /** What the app shows. */
    shown: () => shown,
    /** The next open fails, as a new attempt that shows nothing. */
    failNextOpen: () => {
      failing = true;
    },
    /** The provider's account entering or leaving the first-agent rollout. */
    setRollout: (next: boolean) => {
      inRollout = next;
      for (const listener of [...readinessListeners]) listener();
    },
    /** The hosted provider registering after the join. */
    register: () => {
      registered = true;
      for (const listener of [...agentListeners]) listener();
    },
    /** The provider becoming ready after the join. */
    ready: () => {
      readiness = "ready";
      for (const listener of [...readinessListeners]) listener();
    },
    /** The customer opening another page themselves. */
    go: (kind: string) => {
      attempt++;
      shown = { version: 1, kind };
    },
    /** The shell resolving the page on screen, as Messages does to its
     * first channel, in the same visit. */
    resolve: (channelId: string) => {
      shown = { version: 1, kind: "conversation", channelId };
    },
  };
}

it("makes the first agent, binds onboarding in its DM, opens it ready to type and asks for the only greeting there", async () => {
  const f = fixture();
  await f.run();
  expect(f.open).toHaveBeenCalledExactlyOnceWith([agent], expect.anything());
  expect(f.greet).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ pubkey: agent, solo: dm }),
  );
  expect(f.shown()).toMatchObject({ kind: "conversation", channelId: dm });
  expect(f.held()).toContain(
    `only in your direct message ${dm} with the owner`,
  );
  expect(f.navigation.open).toHaveBeenCalledWith(
    {
      version: 1,
      kind: "conversation",
      channelId: dm,
      scope: { viewer, communityOrigin: origin },
    },
    { focus: "composer" },
  );
  expect(firstDm(scope)).toEqual({ agent, dm, greeted: true, opened: true });
  // Nothing is chosen, pinned or made as a Solo.
  expect(readView(scope, "solo:default-agent", null)).toBeNull();
  await f.run();
  expect(f.create).toHaveBeenCalledOnce();
  expect(f.greet).toHaveBeenCalledOnce();
});

it("resumes an interrupted setup with the same agent and DM, greeting once", async () => {
  const failing = fixture({
    instructions: "",
    created: async () => ({ pubkey: agent }),
  });
  failing.greet.mockRejectedValueOnce(new Error("Provider unreachable"));
  await expect(failing.run()).rejects.toThrow("Provider unreachable");
  expect(firstDm(scope)).toEqual({ agent, dm, opened: true });
  await failing.run();
  expect(failing.create).toHaveBeenCalledOnce();
  expect(failing.open).toHaveBeenCalledOnce();
  expect(failing.greet).toHaveBeenCalledTimes(2);
  expect(failing.greet.mock.calls.map(([input]) => input.solo)).toEqual([
    dm,
    dm,
  ]);
  expect(firstDm(scope)?.greeted).toBe(true);
});

it.each(["unfinished", "listed"] as const)(
  "finishes the agent a failed creation made, %s, and never makes another",
  async (when) => {
    // Another creation would make another agent.
    const keys = [agent, other];
    const f = fixture({
      created: async () => ({ pubkey: keys.shift() ?? "" }),
    });
    f.failNextCreate(when);
    await expect(f.run()).rejects.toThrow();
    expect(firstDm(scope)).toEqual({ agent });
    await f.run();
    expect(f.unfinished()).toBe(false);
    expect(f.greet).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ pubkey: agent, solo: dm }),
    );
    expect(firstDm(scope)).toEqual({ agent, dm, greeted: true, opened: true });
  },
);

it("retries a creation lost before its agent's key came back with the same identity and picture", async () => {
  const f = fixture();
  f.create.mockRejectedValueOnce(new Error("Provider unreachable"));
  await expect(f.run()).rejects.toThrow("Provider unreachable");
  expect(firstDm(scope)).toBeUndefined();
  await f.run();
  const [first, second] = f.create.mock.calls.map(([input]) => input);
  expect(first?.creation).toEqual(expect.any(String));
  expect(second).toMatchObject({
    creation: first?.creation,
    picture: first?.picture,
  });
  expect(firstDm(scope)).toEqual({ agent, dm, greeted: true, opened: true });
});

it("greets the same agent in the same DM once the provider is ready, after it said not yet", async () => {
  const f = fixture();
  f.greet.mockResolvedValueOnce({ status: "not-ready" });
  const failure = await f.run().catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toBeInstanceOf(SetupStopped);
  expect(firstDm(scope)).toEqual({ agent, dm, opened: true });
  await f.run();
  expect(
    f.greet.mock.calls.map(([input]) => [input.pubkey, input.solo]),
  ).toEqual([
    [agent, dm],
    [agent, dm],
  ]);
  expect(f.open).toHaveBeenCalledOnce();
  expect(firstDm(scope)?.greeted).toBe(true);
});

it("binds and greets a saved DM once its agent's listing is read after a restart", async () => {
  writeView(scope, firstDmKey, { agent, dm });
  const f = fixture();
  f.unlist();
  const failure = await f.run().catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toBeInstanceOf(SetupStopped);
  expect(f.greet).not.toHaveBeenCalled();
  f.list();
  await f.run();
  expect(f.held()).toContain(
    `only in your direct message ${dm} with the owner`,
  );
  expect(f.greet).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ pubkey: agent, solo: dm }),
  );
});

it.each([
  { case: "a Solo instead of a DM", options: { channelType: "solo" } },
  {
    case: "a DM with someone else in it",
    options: { members: [viewer, agent, other] },
  },
  {
    case: "other instructions already saved",
    options: { instructions: "Answer in French." },
  },
])("asks for no greeting at all with $case", async ({ options }) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const f = fixture(options);
  await expect(f.run()).rejects.toThrow();
  expect(f.greet).not.toHaveBeenCalled();
  expect(f.navigation.open).not.toHaveBeenCalled();
  vi.useRealTimers();
});

it.each([
  [true, true],
  [false, false],
])(
  "holds a fresh profile's join for its first DM only in the rollout (%s)",
  (rollout, held) => {
    const stop = fixture({ rollout }).start({ fresh: false });
    expect(freshJoinsHeld()).toBe(held);
    stop();
    expect(freshJoinsHeld()).toBe(false);
  },
);

it.each(["ready", "checking"] as const)(
  "releases a stale hold with rollout off while the provider is %s and resumes when eligible",
  async (readiness) => {
    vi.useFakeTimers();
    writeView(scope, firstDmKey, { agent });
    const f = fixture({ rollout: false, readiness });
    holdDefaultChannel(scope, DEFAULT_HOLD_MS);
    const stop = f.start({ fresh: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(defaultHeldUntil(scope)).toBeUndefined();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.greet).not.toHaveBeenCalled();
    expect(f.navigation.open).not.toHaveBeenCalled();
    expect(firstDm(scope)).toEqual({ agent });
    f.setRollout(true);
    f.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.create).not.toHaveBeenCalled();
    expect(f.open).toHaveBeenCalledOnce();
    expect(f.greet).toHaveBeenCalledOnce();
    expect(firstDm(scope)).toMatchObject({ agent, dm, greeted: true });
    stop();
    vi.useRealTimers();
  },
);

it("stops, marking nothing greeted, when the greeting is recorded for another chat", async () => {
  const elsewhere = fixture({
    greetsIn: "22222222-2222-4222-8222-222222222222",
  });
  await expect(elsewhere.run()).rejects.toThrow(
    "can’t be greeted in this chat",
  );
  expect(firstDm(scope)?.greeted).toBeUndefined();
});

it("recovers in the same session from a failed signup lookup, keeping one agent, DM and greeting", async () => {
  vi.useFakeTimers();
  let lookups = 0;
  const f = fixture({
    signup: async () => {
      if (++lookups === 1) throw new Error("Builderlab request failed");
      return SIGNUP;
    },
  });
  f.greet.mockRejectedValueOnce(new Error("Provider unreachable"));
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.create).not.toHaveBeenCalled();
  expect(firstDm(scope)).toBeUndefined();
  // Tried again a little later: made, then the greeting fails once.
  await vi.advanceTimersByTimeAsync(2_000);
  expect(f.create).toHaveBeenCalledOnce();
  expect(firstDm(scope)).toEqual({ agent, dm, opened: true });
  await vi.advanceTimersByTimeAsync(4_000);
  expect(f.greet).toHaveBeenCalledTimes(2);
  expect(firstDm(scope)).toEqual({ agent, dm, greeted: true, opened: true });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.create).toHaveBeenCalledOnce();
  expect(f.open).toHaveBeenCalledOnce();
  expect(f.greet.mock.calls.map(([input]) => input.solo)).toEqual([dm, dm]);
  expect(f.navigation.open).toHaveBeenCalledOnce();
  stop();
  vi.useRealTimers();
});

it("stops for good when the provider says this sign-in isn't a new account's signup", async () => {
  vi.useFakeTimers();
  const f = fixture({ signup: async () => undefined });
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(f.type.remote?.welcome?.signup).toHaveBeenCalledOnce();
  expect(f.create).not.toHaveBeenCalled();
  stop();
  vi.useRealTimers();
});

it("sets up only the first community a new account's signup joins on this device", async () => {
  writeView(
    "onboarding-signup-join.v1",
    ACCOUNT,
    `https://other.example:${viewer}`,
  );
  const f = fixture();
  await expect(f.run()).rejects.toThrow("Not the first join");
  expect(f.create).not.toHaveBeenCalled();
  expect(f.greet).not.toHaveBeenCalled();
});

it("never counts a community restored or joined under another sign-in as the signup's join", async () => {
  for (const joinedUnder of [null, "earlier-sign-in"]) {
    localStorage.clear();
    const f = fixture({ joinedUnder });
    await expect(f.run()).rejects.toThrow("Not the first join");
    expect(f.create).not.toHaveBeenCalled();
  }
});

it("sets up the signup's first join when it comes later, after a restored community", async () => {
  const restored = fixture({ joinedUnder: null });
  await expect(restored.run()).rejects.toThrow("Not the first join");
  const later = `https://later.example:${viewer}`;
  const joined = fixture({ at: later });
  await joined.run();
  expect(joined.create).toHaveBeenCalledOnce();
  expect(joined.greet).toHaveBeenCalledOnce();
  expect(firstDm(later)?.greeted).toBe(true);
  await expect(fixture().run()).rejects.toThrow("Not the first join");
});

it("makes nothing when another sign-in takes over while the agent's settings are chosen", async () => {
  const signups = [SIGNUP, { account: "auth0|other", signIn: "other-sign-in" }];
  const f = fixture({ signup: async () => signups.shift() });
  await expect(f.run()).rejects.toThrow("signed in again");
  expect(f.create).not.toHaveBeenCalled();
  expect(readView(signupKey, ACCOUNT, null)).toBeNull();
});

it("keeps a signup's first join for its retries after a failed setup there", async () => {
  let failing = true;
  const f = fixture({
    created: async () => {
      if (!failing) return { pubkey: agent };
      failing = false;
      throw new Error("Provider unreachable");
    },
  });
  await expect(f.run()).rejects.toThrow("Provider unreachable");
  await f.run();
  expect(f.create).toHaveBeenCalledTimes(2);
  expect(f.greet).toHaveBeenCalledOnce();
});

it("opens the DM again after a failed navigation without greeting again", async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.failNextOpen();
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.greet).toHaveBeenCalledOnce();
  expect(firstDm(scope)).toEqual({ agent, dm, greeted: true });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(f.navigation.open).toHaveBeenCalledTimes(2);
  expect(f.greet).toHaveBeenCalledOnce();
  expect(firstDm(scope)?.opened).toBe(true);
  stop();
  vi.useRealTimers();
});

it("waits out a retry's delay through a burst of updates, then greets on the retry", async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.greet.mockResolvedValueOnce({ status: "not-ready" });
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.greet).toHaveBeenCalledOnce();
  // Provider and agent updates while the retry waits start no other try.
  for (let update = 0; update < 10; update++) {
    f.ready();
    f.register();
  }
  await vi.advanceTimersByTimeAsync(1_000);
  expect(f.greet).toHaveBeenCalledOnce();
  expect(firstDm(scope)).toEqual({ agent, dm, opened: true });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(f.greet).toHaveBeenCalledTimes(2);
  expect(firstDm(scope)).toEqual({ agent, dm, greeted: true, opened: true });
  stop();
  vi.useRealTimers();
});

it("lets Messages open its default once the rollout turns off while a retry waits", async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.greet.mockResolvedValueOnce({ status: "not-ready" });
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(defaultHeldUntil(scope)).toBeDefined();
  f.setRollout(false);
  expect(defaultHeldUntil(scope)).toBeUndefined();
  stop();
  vi.useRealTimers();
});

it("leaves a page the customer opened meanwhile, greeting once in the DM", async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.failNextOpen();
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  f.go("settings");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(f.navigation.open).toHaveBeenCalledOnce();
  expect(f.greet).toHaveBeenCalledOnce();
  expect(firstDm(scope)).toEqual({ agent, dm, greeted: true, opened: true });
  stop();
  vi.useRealTimers();
});

it("still opens the DM when Messages resolved to its first channel in the same visit, but not after the customer opened something", async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.resolve("general");
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.navigation.open).toHaveBeenCalledOnce();
  expect(f.navigation.open.mock.calls[0]?.[0]).toMatchObject({ channelId: dm });
  stop();
  localStorage.clear();
  let meanwhile = () => {};
  const g = fixture({
    signup: async () => {
      meanwhile();
      return SIGNUP;
    },
  });
  meanwhile = () => g.go("settings");
  const stopped = g.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(g.greet).toHaveBeenCalledOnce();
  expect(g.navigation.open).not.toHaveBeenCalled();
  expect(firstDm(scope)?.opened).toBe(true);
  stopped();
  vi.useRealTimers();
});

it("opens the DM over Messages' first channel with the app's navigation, and leaves a page the customer opens", async () => {
  vi.useFakeTimers();
  const host = createNavigationController(createMemoryHistory(homeTarget));
  const messages = {
    version: 1,
    kind: "page",
    pluginId: "buzz.channels",
    pageId: "channels",
  } as const;
  void host.navigation.open(messages);
  // Messages settles on its first channel while the agent is set up.
  const f = fixture({
    host,
    signup: async () => {
      host.resolve(host.navigation.snapshot().attempt, {
        version: 1,
        kind: "conversation",
        channelId: "general",
        scope: { viewer, communityOrigin: origin },
      });
      return SIGNUP;
    },
  });
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.greet).toHaveBeenCalledOnce();
  expect(host.navigation.snapshot().entry.target).toMatchObject({
    kind: "conversation",
    channelId: dm,
  });
  stop();

  localStorage.clear();
  const other = createNavigationController(createMemoryHistory(homeTarget));
  void other.navigation.open(messages);
  const g = fixture({
    host: other,
    signup: async () => {
      void other.navigation.open({ version: 1, kind: "settings" });
      return SIGNUP;
    },
  });
  const stopped = g.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(other.navigation.snapshot().entry.target).toMatchObject({
    kind: "settings",
  });
  expect(firstDm(scope)?.opened).toBe(true);
  stopped();
  vi.useRealTimers();
});

it("with the app's navigation, retries a failed DM open once without greeting again, unless the customer has opened something since", async () => {
  vi.useFakeTimers();
  const messages = {
    version: 1,
    kind: "page",
    pluginId: "buzz.channels",
    pageId: "channels",
  } as const;
  const app = () => {
    const host = createNavigationController(createMemoryHistory(homeTarget));
    void host.navigation.open(messages);
    const open = vi.fn(host.navigation.open);
    return {
      host,
      open,
      wrapped: { ...host, navigation: { ...host.navigation, open } },
      showing: () => host.navigation.snapshot().entry.target,
      fail: () =>
        host.complete(host.navigation.snapshot().attempt, {
          status: "failed",
          reason: "unavailable",
        }),
      present: () =>
        host.complete(host.navigation.snapshot().attempt, {
          status: "opened",
        }),
    };
  };

  const a = app();
  const f = fixture({ host: a.wrapped });
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(a.open).toHaveBeenCalledOnce();
  expect(a.fail()).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(firstDm(scope)).toEqual({ agent, dm, greeted: true });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(a.open).toHaveBeenCalledTimes(2);
  expect(a.showing()).toMatchObject({ kind: "conversation", channelId: dm });
  expect(a.present()).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(firstDm(scope)).toEqual({ agent, dm, greeted: true, opened: true });
  expect(f.greet).toHaveBeenCalledOnce();
  stop();

  localStorage.clear();
  const b = app();
  const g = fixture({ host: b.wrapped });
  const stopped = g.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(b.fail()).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  void b.host.navigation.open({ version: 1, kind: "settings" });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(b.open).toHaveBeenCalledOnce();
  expect(b.showing()).toMatchObject({ kind: "settings" });
  expect(firstDm(scope)?.opened).toBe(true);
  expect(g.greet).toHaveBeenCalledOnce();
  stopped();
  vi.useRealTimers();
});

it("keeps Messages from its default channel through a slow eligible join until the DM opens, ready to type", async () => {
  vi.useFakeTimers();
  let answer = (_signup: typeof SIGNUP | undefined) => {};
  // One slow answer, the same on every ask.
  const answered = new Promise<typeof SIGNUP | undefined>(
    (resolve) => (answer = resolve),
  );
  const f = fixture({ signup: () => answered });
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(defaultHeldUntil(scope)).toBeDefined();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(defaultHeldUntil(scope)).toBeDefined();
  answer(SIGNUP);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.navigation.open).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: "conversation", channelId: dm }),
    { focus: "composer" },
  );
  expect(defaultHeldUntil(scope)).toBeUndefined();
  stop();
  vi.useRealTimers();
});

it("lets Messages open its default at once for a returning customer, and holds nothing on their later sessions", async () => {
  vi.useFakeTimers();
  const f = fixture({ signup: async () => undefined });
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(defaultHeldUntil(scope)).toBeUndefined();
  stop();
  const again = fixture({ signup: async () => undefined });
  const stopped = again.start();
  expect(defaultHeldUntil(scope)).toBeUndefined();
  stopped();
  vi.useRealTimers();
});

it("lets Messages go on a setup that stops for good, and doesn't take over once the hold ran out", async () => {
  vi.useFakeTimers();
  const stoppedSetup = fixture({ instructions: "Answer in French." });
  const stop = stoppedSetup.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(defaultHeldUntil(scope)).toBeUndefined();
  expect(stoppedSetup.navigation.open).not.toHaveBeenCalled();
  stop();

  localStorage.clear();
  let answer = (_signup: typeof SIGNUP | undefined) => {};
  // One slow answer, the same on every ask.
  const answered = new Promise<typeof SIGNUP | undefined>(
    (resolve) => (answer = resolve),
  );
  const late = fixture({ signup: () => answered });
  const stopped = late.start();
  await vi.advanceTimersByTimeAsync(25_000);
  expect(defaultHeldUntil(scope)).toBeUndefined();
  answer(SIGNUP);
  await vi.advanceTimersByTimeAsync(0);
  // Greeted in its DM, unread, while the owner stays where Messages fell back.
  expect(late.greet).toHaveBeenCalledOnce();
  expect(late.navigation.open).not.toHaveBeenCalled();
  expect(firstDm(scope)).toEqual({ agent, dm, greeted: true, opened: true });
  stopped();
  vi.useRealTimers();
});

it("holds nothing for a session resuming a setup this device already began", async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.greet.mockRejectedValueOnce(new Error("Provider unreachable"));
  await expect(f.run()).rejects.toThrow();
  const resumed = fixture();
  const stop = resumed.start();
  expect(defaultHeldUntil(scope)).toBeUndefined();
  await vi.advanceTimersByTimeAsync(0);
  expect(resumed.greet).toHaveBeenCalledOnce();
  stop();
  vi.useRealTimers();
});

it("opens a DM whose open was cut off when a later session starts, greeting no more", async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.failNextOpen();
  await expect(f.run()).rejects.toThrow("couldn’t open");
  expect(firstDm(scope)).toEqual({ agent, dm, greeted: true });
  const later = fixture();
  const stop = later.start({ fresh: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(later.navigation.open).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ channelId: dm }),
    { focus: "composer" },
  );
  expect(later.greet).not.toHaveBeenCalled();
  expect(firstDm(scope)?.opened).toBe(true);
  stop();
  vi.useRealTimers();
});

it("leaves a channel the customer chose while the provider was still checking, greeting in the DM without taking over", async () => {
  vi.useFakeTimers();
  const f = fixture({ readiness: "checking" });
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(defaultHeldUntil(scope)).toBeDefined();
  f.go("beta");
  f.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(defaultHeldUntil(scope)).toBeUndefined();
  expect(f.greet).toHaveBeenCalledOnce();
  expect(f.navigation.open).not.toHaveBeenCalled();
  expect(firstDm(scope)).toEqual({ agent, dm, greeted: true, opened: true });
  stop();
  vi.useRealTimers();
});

it("opens the DM first on an untouched join whose provider was still checking, once it is ready", async () => {
  vi.useFakeTimers();
  const f = fixture({ readiness: "checking" });
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(defaultHeldUntil(scope)).toBeDefined();
  f.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.navigation.open).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ channelId: dm }),
    { focus: "composer" },
  );
  expect(defaultHeldUntil(scope)).toBeUndefined();
  stop();
  vi.useRealTimers();
});

it("lets Messages open before a late provider confirms the rollout, then greets in the DM", async () => {
  vi.useFakeTimers();
  const f = fixture({ registered: false });
  const stop = f.start();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(defaultHeldUntil(scope)).toBeUndefined();
  expect(f.navigation.open).not.toHaveBeenCalled();
  f.register();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.navigation.open).not.toHaveBeenCalled();
  expect(f.greet).toHaveBeenCalledOnce();
  stop();
  vi.useRealTimers();
});
