import {
  firstDm,
  firstDmKey,
  type FirstDm,
} from "../../../features/agents/first-dm";
import type { Agents } from "../../../features/agents/service";
import type { RegisteredAgentType } from "../../../features/agents/types";
import { randomAgentAvatar } from "../../../features/agents/avatar-packs";
import { wssOrigin } from "../../../features/communities/destination";
import type { Navigation } from "../../../features/navigation/controller";
import type { RelayData } from "../../../features/relay/service";
import type { RelaySession } from "../../../features/relay/session";
import {
  defaultHeldUntil,
  holdFreshJoins,
  releaseDefaultChannel,
} from "../../../features/channels/default-hold";
import { readView, writeView } from "../../../shared/view-state";
import { coveredJoinSignIn } from "../../../features/communities/covered-join";
import {
  FIRST_AGENT_TIMEOUT_MS,
  firstAgentConfig,
  firstHostedType,
} from "../../bestie/first-agent";
import { FIRST_AGENT_NAME } from "../../bestie/onboarding";
import {
  bindOnboardingInstructions,
  retireScriptedOnboarding,
  SetupStopped,
} from "./instructions";
import { retireLegacyChatSteps } from "./continue";

const checkedKey = "onboarding-first-join-checked.v1";
const signupKey = "onboarding-signup-join.v1";
const VERIFY_ATTEMPTS = 3;
const VERIFY_DELAY_MS = 1_000;

const save = (scope: string, record: FirstDm) => {
  if (!writeView(scope, firstDmKey, record))
    throw new Error("Your agent’s setup couldn’t be saved on this device.");
};

const ELSEWHERE =
  "Your agent can’t be greeted in this chat, so this setup starts nothing.";

/** Whether `dm` is, by a strong read of the relay's roster, the viewer's
 * unarchived direct message with exactly `agent`; undefined while the roster
 * can't be read. */
async function verifiedDm(
  session: RelaySession,
  agent: string,
  dm: string,
  signal: AbortSignal,
) {
  await session.channels.resolve?.([dm], { signal, consistency: "strong" });
  if (
    !(await session.channels.refreshRoster?.(dm, {
      signal,
      consistency: "strong",
    }))
  )
    return undefined;
  const channel = session.channels.get?.(dm);
  if (!channel) return undefined;
  const members = channel.members ?? [];
  return (
    channel.channelType === "dm" &&
    !channel.archived &&
    !!session.viewer &&
    new Set(members).size === 2 &&
    members.includes(session.viewer) &&
    members.includes(agent)
  );
}

/** The signed-in account and sign-in, when its provider verified that
 * sign-in as the account's own signup. A failed lookup throws. */
function currentSignup(type: RegisteredAgentType) {
  return type.remote?.welcome?.signup?.({
    signal: AbortSignal.timeout(FIRST_AGENT_TIMEOUT_MS),
  });
}

/** The signup `scope` is the first community this device joined under, as
 * its provider verified it: a fresh join completed under that very sign-in,
 * never a community restored or joined before it. Once its agent is made
 * there, that join is kept for the account, so its retries answer it and any
 * other community nothing. A failed lookup throws, so it can be asked again;
 * only no answer is final. */
async function signupJoin(type: RegisteredAgentType, scope: string) {
  const signup = await currentSignup(type);
  if (!signup) return undefined;
  const joined = readView<string | null>(signupKey, signup.account, null);
  if (joined) return joined === scope ? signup : undefined;
  return coveredJoinSignIn(scope) === signup.signIn ? signup : undefined;
}

/** Moves a first agent an earlier version greeted onto its own onboarding:
 * the scripted instructions give way where the owner hasn't changed them,
 * and the chat steps that version saved on this device are retired. Nothing
 * is opened or greeted again. Answers whether nothing is left to do: false
 * while the agent's listing, which both need, hasn't loaded, so its arrival
 * tries again. */
export async function upgradeGreetedFirstDm({
  agents,
  scope,
  origin,
  record,
  signal,
}: {
  agents: Agents;
  scope: string;
  origin: string;
  record: FirstDm;
  signal: AbortSignal;
}) {
  if (!record.greeted || !record.dm) return true;
  const retired = await retireScriptedOnboarding({
    agents,
    scope,
    agent: record.agent,
    community: origin,
    chat: record.dm,
    signal,
  });
  // Both run, so neither waits on the other; either may be left for later.
  const stepped = await retireLegacyChatSteps(
    agents,
    scope,
    record.agent,
    record.dm,
  );
  return retired && stepped;
}

/** Sets up a new customer's first agent in a direct message with them, with
 * no Bestie choice, pin or Solo: makes the agent, opens and checks the DM,
 * binds its onboarding there, has its provider greet there once, then opens
 * the DM unless the customer has opened anything since `visit`. Each step is
 * saved, so a later attempt resumes the same agent and DM and never greets
 * again. `SetupStopped` means trying again would change nothing: another
 * device's first agent, a chat that isn't exactly the two of them, other
 * instructions, or a greeting elsewhere. Any other failure may pass.
 * Answers whether nothing is left to do: false while an earlier version's
 * onboarding still waits on the agent's listing to move on. */
export async function setUpFirstDm({
  agents,
  type,
  session,
  scope,
  origin,
  navigation,
  visit,
  mayOpen = () => true,
  signal,
}: {
  agents: Agents;
  type: RegisteredAgentType;
  session: RelaySession;
  scope: string;
  origin: string;
  navigation: Pick<Navigation, "open" | "snapshot">;
  /** The navigation attempt on screen when setup began, moved on by this
   * setup's own opens. The shell resolving that visit, as Messages does to
   * its first channel, keeps it; anything the customer opens starts another. */
  visit: { id: string };
  /** Whether opening the DM is still welcome: false once Messages fell back
   * to its own default, so a late setup doesn't take over. */
  mayOpen?: () => boolean;
  signal: AbortSignal;
}) {
  const greet = type.remote?.welcome?.greet;
  if (!greet) throw new SetupStopped("This provider can’t greet first agents.");
  let record = firstDm(scope);
  const upgraded = record?.greeted
    ? await upgradeGreetedFirstDm({ agents, scope, origin, record, signal })
    : true;
  if (record?.opened && record.greeted) return upgraded;
  if (!record) {
    const signup = await signupJoin(type, scope);
    if (!signup) {
      writeView(scope, checkedKey, true);
      throw new SetupStopped("Not the first join of a new account’s signup.");
    }
    const config = await firstAgentConfig(
      type,
      AbortSignal.timeout(FIRST_AGENT_TIMEOUT_MS),
    );
    // The agent is made under whoever is signed in now: only that signup.
    const still = await currentSignup(type);
    if (still?.account !== signup.account || still.signIn !== signup.signIn)
      throw new SetupStopped("You signed in again before your agent was made.");
    if (!writeView(signupKey, signup.account, scope))
      throw new Error("Your agent’s setup couldn’t be saved on this device.");
    const made = await agents.create({
      type: type.key,
      name: FIRST_AGENT_NAME,
      picture: randomAgentAvatar().url,
      config,
      community: origin,
    });
    record = { agent: made.pubkey };
    save(scope, record);
  }
  const { agent } = record;
  const dm = record.dm ?? (await session.directMessages.open([agent], signal));
  let saved: FirstDm = { ...record, dm };
  const mark = (step: Partial<FirstDm>) => {
    saved = { ...saved, ...step };
    save(scope, saved);
  };
  if (!record.dm) mark({});
  if (!saved.greeted) {
    // A DM just opened may take a moment to show its two members.
    for (let attempt = 1; ; attempt++) {
      const verified = await verifiedDm(session, agent, dm, signal);
      if (verified) break;
      if (verified === false)
        throw new SetupStopped(
          "That chat isn’t your direct message with your agent alone.",
        );
      if (attempt === VERIFY_ATTEMPTS)
        throw new Error("Your chat with your agent isn’t ready yet.");
      await new Promise((resolve) => setTimeout(resolve, VERIFY_DELAY_MS));
    }
    await bindOnboardingInstructions({
      agents,
      scope,
      agent,
      community: origin,
      chat: dm,
      signal,
    });
  }
  // The customer lands in the DM, ready to type, as its greeting is asked
  // for; a page they opened meanwhile stays.
  let opening: Promise<{ status: string; reason?: string }> | undefined;
  if (!saved.opened) {
    const viewer = session.viewer;
    if (!viewer) throw new Error("Signed out before the chat opened.");
    if (mayOpen() && navigation.snapshot().attempt.id === visit.id) {
      opening = navigation.open(
        {
          version: 1,
          kind: "conversation",
          channelId: dm,
          scope: { viewer, communityOrigin: origin },
        },
        { focus: "composer" },
      );
      visit.id = navigation.snapshot().attempt.id;
    } else mark({ opened: true });
  }
  let unopened: Error | undefined;
  try {
    if (!saved.greeted) {
      const greeting = await greet({
        pubkey: agent,
        community: wssOrigin(origin),
        solo: dm,
        signal,
      });
      if (
        greeting.status !== "started" ||
        greeting.agent !== agent ||
        greeting.solo !== dm
      )
        throw new SetupStopped(ELSEWHERE);
      mark({ greeted: true });
    }
  } finally {
    if (opening) {
      const opened = await opening;
      if (opened.status === "failed")
        unopened = new Error(`Your chat couldn’t open: ${opened.reason}.`);
      else mark({ opened: true });
    }
  }
  // A failed open is tried again later, opening only the DM: its greeting
  // is not asked for again.
  if (unopened) throw unopened;
  return upgraded;
}

const RETRIES = 5;
const RETRY_DELAY_MS = 2_000;

/** Runs `setUpFirstDm` for each community and account a session joins,
 * whenever its hosted provider is ready, independent of Bestie. A failure
 * that may pass is tried again in the same session, a little later each
 * time, resuming where it stopped. */
export function startFirstDm(
  relay: RelayData,
  agents: Agents,
  navigation: Pick<Navigation, "open" | "snapshot"> &
    Partial<Pick<Navigation, "subscribe">>,
) {
  const settled = new Set<string>();
  const starts = new Map<
    string,
    { visit: { id: string }; mayOpen: () => boolean }
  >();
  const running = new Set<string>();
  const missed = new Set<string>();
  const failures = new Map<string, number>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let disposed = false;
  let watched: readonly RegisteredAgentType[] = [];
  let stopProviders = () => {};
  const reconcile = () => {
    if (disposed) return;
    const types = agents.types();
    if (types !== watched) {
      stopProviders();
      watched = types;
      const stops = types.flatMap((type) =>
        type.provider ? [type.provider.subscribe(reconcile)] : [],
      );
      stopProviders = () => {
        for (const stop of stops) stop();
      };
    }
    const { status, scope, viewer, origin, session } = relay.snapshot();
    if (
      status !== "ready" ||
      !viewer ||
      !origin ||
      !scope?.endsWith(`:${viewer}`)
    )
      return;
    // Where the customer is as the session starts, before any provider is
    // ready: anything they open after it is theirs to keep.
    let start = starts.get(scope);
    if (!start) {
      const record = firstDm(scope);
      start = {
        visit: { id: navigation.snapshot().attempt.id },
        // A fresh join's hold, set before Messages could choose a default,
        // or a setup this device began whose DM didn't open yet.
        mayOpen:
          defaultHeldUntil(scope) !== undefined
            ? () => defaultHeldUntil(scope) !== undefined
            : () => !!record && !record.opened,
      };
      starts.set(scope, start);
    }
    // A choice of the customer's own ends the wait; setup's own opens, while
    // it runs, move the visit with them.
    if (
      !running.has(scope) &&
      navigation.snapshot().attempt.id !== start.visit.id
    )
      releaseDefaultChannel(scope);
    const done = firstDm(scope);
    if (settled.has(scope)) return;
    // A change while a step runs is kept for once it ends.
    if (running.has(scope)) {
      missed.add(scope);
      return;
    }
    const found = firstHostedType(types);
    // A setup this device finished before only has an earlier version's
    // onboarding to move on, once its provider is ready.
    if (done?.opened && done.greeted) {
      if (found.status === "ready")
        run(scope, session, () =>
          upgradeGreetedFirstDm({
            agents,
            scope,
            origin,
            record: done,
            signal: session.lifetimeSignal,
          }),
        );
      return;
    }
    // A customer already checked has nothing coming: Messages goes on at
    // once. A fresh join is held only when a signed-in hosted account covers
    // the community, so a provider not registered or ready yet keeps the
    // hold until its deadline.
    if (readView<unknown>(scope, checkedKey, null) === true)
      releaseDefaultChannel(scope);
    if (found.status !== "ready") return;
    const visit = start.visit;
    run(scope, session, () =>
      setUpFirstDm({
        agents,
        type: found.type,
        session,
        scope,
        origin,
        navigation,
        visit,
        mayOpen: start.mayOpen,
        signal: session.lifetimeSignal,
      }),
    );
  };
  /** Runs one setup step for `scope` at a time: one that finishes settles the
   * scope; one that may pass is tried again, a little later each time. */
  const run = (
    scope: string,
    session: RelaySession,
    step: () => Promise<boolean>,
  ) => {
    running.add(scope);
    missed.delete(scope);
    // Unfinished without a failure: a change it missed while running is
    // what it waits for. A failure waits for its own retry instead.
    let waiting = false;
    void step()
      .then(
        (finished) => {
          waiting = !finished;
          if (!finished) return;
          settled.add(scope);
          releaseDefaultChannel(scope);
        },
        (reason: unknown) => {
          if (session.lifetimeSignal.aborted) return;
          const failed = (failures.get(scope) ?? 0) + 1;
          failures.set(scope, failed);
          // A failure that may pass keeps Messages waiting, within its
          // bounded hold, for the retry; one that won't lets it go now.
          if (reason instanceof SetupStopped || failed > RETRIES) {
            settled.add(scope);
            releaseDefaultChannel(scope);
            console.warn("The first agent's setup stopped", reason);
            return;
          }
          const timer = setTimeout(
            () => {
              timers.delete(timer);
              reconcile();
            },
            RETRY_DELAY_MS * 2 ** (failed - 1),
          );
          timers.add(timer);
        },
      )
      .finally(() => {
        running.delete(scope);
        if (missed.delete(scope) && waiting) reconcile();
      });
  };
  // A fresh profile's join waits, briefly, for its first DM from here on.
  const stopHolding = holdFreshJoins();
  const stopRelay = relay.subscribe(reconcile);
  const stopNavigation = navigation.subscribe?.(reconcile) ?? (() => {});
  const stopAgents = agents.subscribe(reconcile);
  reconcile();
  return () => {
    disposed = true;
    for (const timer of timers) clearTimeout(timer);
    stopHolding();
    stopRelay();
    stopNavigation();
    stopAgents();
    stopProviders();
  };
}
