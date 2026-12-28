import {
  firstDm,
  firstDmKey,
  type FirstDm,
  recognizeFirstDm,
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
import { firstAgentRollout } from "../../../features/agents/first-agent-rollout";
import { coveredJoinSignIn } from "../../../features/communities/covered-join";
import {
  FIRST_AGENT_TIMEOUT_MS,
  firstAgentConfig,
  firstHostedType,
} from "../../bestie/first-agent";
import { FIRST_AGENT_NAME } from "../../bestie/onboarding";
import { bindOnboardingInstructions, SetupStopped } from "./instructions";

const checkedKey = "onboarding-first-join-checked.v1";
const signupKey = "onboarding-signup-join.v1";
const creationKey = "onboarding-first-agent-creation.v1";
const VERIFY_ATTEMPTS = 3;
const VERIFY_DELAY_MS = 1_000;

const save = (scope: string, record: FirstDm) => {
  if (!writeView(scope, firstDmKey, record))
    throw new Error("Your agent’s setup couldn’t be saved on this device.");
};

type Creation = { account: string; id: string; picture: string };

/** The identity and picture the signup of `account` makes its first agent in
 * `scope` with, saved before it is made, so every retry of that creation
 * finishes the same agent. */
function creationFor(scope: string, account: string): Creation {
  const saved = readView<Partial<Creation> | null>(scope, creationKey, null);
  if (
    saved?.account === account &&
    typeof saved.id === "string" &&
    typeof saved.picture === "string"
  )
    return saved as Creation;
  const made = {
    account,
    id: crypto.randomUUID(),
    picture: randomAgentAvatar().url,
  };
  if (!writeView(scope, creationKey, made))
    throw new Error("Your agent’s setup couldn’t be saved on this device.");
  return made;
}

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

/** Sets up a new customer's first agent in a direct message with them, with
 * no Bestie choice, pin or Solo: makes the agent, opens and checks the DM,
 * binds its onboarding there, has its provider greet there once, then opens
 * the DM unless the customer has opened anything since `visit`. Each step is
 * saved, so a later attempt resumes the same agent and DM and never greets
 * again. `SetupStopped` means trying again would change nothing: another
 * device's first agent, a chat that isn't exactly the two of them, other
 * instructions, or a greeting elsewhere. Any other failure may pass. */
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
  if (record?.opened && record.greeted) return;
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
    const creation = creationFor(scope, signup.account);
    // Its key is kept before its setup runs, so a setup that fails, even
    // after listing it, is finished later, never made again.
    const made = await agents.create({
      type: type.key,
      name: FIRST_AGENT_NAME,
      picture: creation.picture,
      config,
      community: origin,
      creation: creation.id,
      provisioned: (pubkey) => save(scope, { agent: pubkey }),
    });
    record = { agent: made.pubkey };
  } else if (agents.find(record.agent)?.unfinished)
    await agents.finish(record.agent);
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
      // Not ready yet is passing: the same agent and DM are greeted later.
      if (greeting.status === "not-ready")
        throw new Error("Your agent isn’t ready to greet you yet.");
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
  const failures = new Map<string, number>();
  /** Scopes whose retry waits out its delay: updates meanwhile start none. */
  const waiting = new Set<string>();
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
    if (running.has(scope)) return;
    if (done?.opened && done.greeted) {
      settled.add(scope);
      releaseDefaultChannel(scope);
      return;
    }
    const found = firstHostedType(types);
    // A customer already checked has nothing coming: Messages goes on at
    // once. A fresh join is held only when a signed-in hosted account covers
    // the community, so a provider not registered or ready yet keeps the
    // hold until its deadline.
    if (readView<unknown>(scope, checkedKey, null) === true)
      releaseDefaultChannel(scope);
    // Outside the rollout nothing is set up or resumed, whatever this device
    // saved earlier, and Messages goes on at once.
    if (!firstAgentRollout(agents)) {
      releaseDefaultChannel(scope);
      return;
    }
    if (waiting.has(scope) || found.status !== "ready") return;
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
    step: () => Promise<void>,
  ) => {
    running.add(scope);
    void step()
      .then(
        () => {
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
          waiting.add(scope);
          const timer = setTimeout(
            () => {
              timers.delete(timer);
              waiting.delete(scope);
              reconcile();
            },
            RETRY_DELAY_MS * 2 ** (failed - 1),
          );
          timers.add(timer);
        },
      )
      .finally(() => {
        running.delete(scope);
      });
  };
  // In the rollout, a fresh profile's join waits, briefly, for its first DM,
  // and messages there tag the greeted agent before its profile loads.
  const stopHolding = holdFreshJoins(() => firstAgentRollout(agents));
  const stopRecognizing = recognizeFirstDm(
    (scope) => scope === relay.snapshot().scope && firstAgentRollout(agents),
  );
  const stopRelay = relay.subscribe(reconcile);
  const stopNavigation = navigation.subscribe?.(reconcile) ?? (() => {});
  const stopAgents = agents.subscribe(reconcile);
  reconcile();
  return () => {
    disposed = true;
    for (const timer of timers) clearTimeout(timer);
    stopHolding();
    stopRecognizing();
    stopRelay();
    stopNavigation();
    stopAgents();
    stopProviders();
  };
}
