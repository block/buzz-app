import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  ComposerAccessoryProps,
  MessageRenderer,
  TargetOpener,
} from "../../../features/conversation/contracts";
import type { Agents } from "../../../features/agents/service";
import { useAgent } from "../../../features/agents/react";
import { useFirstAgentRollout } from "../../../features/agents/first-agent-rollout";
import type { ChannelMessage } from "../../../features/relay/contracts";
import { useChannelWindow } from "../../../features/relay/react";
import type { RelayData } from "../../../features/relay/service";
import type { RelaySession } from "../../../features/relay/session";
import { MessageMarkdown } from "../../../features/messages/MessageMarkdown";
import { Button } from "../../../shared/design-system/ui/Button";
import {
  readView,
  subscribeView,
  viewRevision,
  writeView,
} from "../../../shared/view-state";
import { FIRST_AGENT_NAME } from "../../bestie/onboarding";
import { parseMessageDataEnvelope } from "../../webhooks/message-data";
import { AgentIdentityDialog } from "../AgentIdentityDialog";
import { continueAfterAvatar } from "./continue";
import {
  firstDmKey,
  greetedFirstDmAgent,
} from "../../../features/agents/first-dm";

/** The schema of the message data `avatar_picker_offer` signs onto the
 * first agent's offer to let the owner choose its avatar. */
export const AVATAR_OFFER_SCHEMA = "buzz:first-agent-avatar-offer";

const isAvatarOffer = (message: ChannelMessage) =>
  parseMessageDataEnvelope(message, AVATAR_OFFER_SCHEMA)?.version === "1";

/** Whether `offer` is the newest avatar offer from `agent` in a DM window
 * that is current: loaded from the relay, not a cached copy, and not missing
 * newer messages. */
function openOffer(
  window: ReturnType<RelaySession["channels"]["window"]>,
  agent: string,
  offer: string,
) {
  if (
    window.status !== "ready" ||
    window.freshness === "cached" ||
    window.hasNewer ||
    window.refreshing
  )
    return false;
  const newest = window.rows
    .filter((row) => row.authorId === agent && isAvatarOffer(row))
    .at(-1);
  return newest?.id === offer;
}

/** An offer the owner saved an avatar from: `saved` once the picture is
 * written, `done` once the agent was told to go on. Only the latest is kept;
 * an older offer is superseded by any newer one anyway. */
type Offer = Readonly<{ offer: string; step: "saved" | "done" }>;

const offerKey = (agent: string) => `onboarding-avatar.v1:${agent}`;

function readOffer(scope: string, agent: string): Offer | undefined {
  const saved = readView<unknown>(scope, offerKey(agent), null);
  if (!saved || typeof saved !== "object") return;
  const { offer, step } = saved as Record<string, unknown>;
  return typeof offer === "string" && (step === "saved" || step === "done")
    ? { offer, step }
    : undefined;
}

/** The first agent's avatar offer, drawn with a Choose avatar action when it
 * is the owner's own first DM, greeted while the rollout is on, the agent
 * signed it, and it is the newest offer there still open. Clients without
 * this renderer show its text. */
export function avatarOfferRenderer(
  agents: Agents,
  relay: Pick<RelayData, "snapshot">,
): MessageRenderer {
  return {
    id: "first-agent-avatar-offer",
    title: "Avatar offer",
    // Whether it is the first DM's is read as it renders, which follows the
    // rollout and the greeting as they change.
    matches: (message) =>
      (message.signerId ?? message.authorId) === message.authorId &&
      !message.forward &&
      isAvatarOffer(message),
    component: (props) => (
      <AvatarOffer {...props} agents={agents} relay={relay} />
    ),
  };
}

type OfferProps = TargetOpener & {
  message: ChannelMessage;
  agents: Agents;
  relay: Pick<RelayData, "snapshot">;
};

function AvatarOffer(props: OfferProps) {
  const { message, agents, relay, open: openTarget, canOpen } = props;
  const { session, scope = "" } = relay.snapshot();
  useSyncExternalStore(
    (listener) => subscribeView(scope, listener, firstDmKey),
    () => viewRevision(scope, firstDmKey),
  );
  // A first DM greeted while the rollout was on offers nothing once it is off.
  const rollout = useFirstAgentRollout(agents);
  const verified =
    rollout &&
    greetedFirstDmAgent(scope, message.channelId) === message.authorId;
  return (
    <div className="flex flex-col gap-2">
      <MessageMarkdown
        row={message}
        session={session}
        scope={scope}
        media={session.media}
        onOpenLink={openTarget}
        canOpenLink={canOpen}
      />
      {verified && <OfferActions {...props} />}
    </div>
  );
}

function OfferActions({ message, agents, relay }: OfferProps) {
  const { session, scope = "" } = relay.snapshot();
  const pubkey = message.authorId;
  const dm = message.channelId;
  useSyncExternalStore(
    (listener) => subscribeView(scope, listener, offerKey(pubkey)),
    () => viewRevision(scope, offerKey(pubkey)),
  );
  const window = useChannelWindow(session.channels, dm);
  const agent = useAgent(agents, pubkey)?.agent;
  const returnFocus = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  const [failed, setFailed] = useState("");
  const saved = readOffer(scope, pubkey);
  const mine = saved?.offer === message.id ? saved.step : undefined;
  const current = openOffer(window, pubkey, message.id);
  const write = (step: Offer["step"]) =>
    writeView(scope, offerKey(pubkey), { offer: message.id, step });
  const goOn = async () => {
    if (!agent) throw new Error("Your agent is still loading. Try again.");
    try {
      await continueAfterAvatar(agents, agent, dm);
    } catch (reason) {
      setFailed(reason instanceof Error ? reason.message : String(reason));
      throw reason;
    }
    setFailed("");
    write("done");
  };
  const latest = useRef(goOn);
  latest.current = goOn;
  // A save whose go-ahead was cut off, by a closed app or a lost answer, is
  // sent again once this offer shows; the provider runs the same turn.
  const resuming = mine === "saved" && !!agent && !picking;
  useEffect(() => {
    if (resuming) latest.current().catch(() => {});
  }, [resuming]);
  return (
    <>
      {mine === "done" ? (
        <p className="text-body-sm text-secondary">Avatar saved.</p>
      ) : mine === "saved" ? (
        failed && (
          <div className="flex items-center gap-2 text-body-sm text-secondary">
            <span>{failed}</span>
            <Button size="sm" onClick={() => goOn().catch(() => {})}>
              Try again
            </Button>
          </div>
        )
      ) : (
        current &&
        agent && (
          <div>
            <Button
              ref={returnFocus}
              size="sm"
              onClick={() => {
                if (openOffer(session.channels.window(dm), pubkey, message.id))
                  setPicking(true);
              }}
            >
              Choose avatar
            </Button>
          </div>
        )
      )}
      {picking && agent && (
        <AgentIdentityDialog
          agent={agent}
          agents={agents}
          finalFocus={returnFocus}
          onClose={() => setPicking(false)}
          onSaved={async () => {
            if (readOffer(scope, pubkey)?.offer !== message.id) write("saved");
            await goOn();
          }}
        />
      )}
    </>
  );
}

/** Keeps the first agent's name current wherever it shows: a name it gave
 * itself is listed, and shows in Agents and the composer as in the open DM,
 * once its next message there arrives, without reopening. Only in its greeted
 * first DM while the rollout is on, and only while it is listed with the
 * name it was made with; any other composer reads nothing. */
export function onboardingAccessory(agents: Agents) {
  return function OnboardingAccessory({
    session,
    scope,
    channelId,
  }: ComposerAccessoryProps) {
    useSyncExternalStore(
      (listener) => subscribeView(scope, listener, firstDmKey),
      () => viewRevision(scope, firstDmKey),
    );
    const rollout = useFirstAgentRollout(agents);
    const pubkey = rollout && greetedFirstDmAgent(scope, channelId);
    return pubkey ? (
      <NameRefresh
        key={`${scope}:${channelId}:${pubkey}`}
        agents={agents}
        session={session}
        channelId={channelId}
        pubkey={pubkey}
      />
    ) : null;
  };
}

function NameRefresh({
  agents,
  session,
  channelId,
  pubkey,
}: {
  agents: Agents;
  session: RelaySession;
  channelId: string;
  pubkey: string;
}) {
  const window = useChannelWindow(session.channels, channelId);
  const agent = useAgent(agents, pubkey)?.agent;
  const said = window.rows.filter((row) => row.authorId === pubkey).at(-1)?.id;
  const unnamed = !!agent && agent.name === FIRST_AGENT_NAME;
  // Checks belong to this composer's session: none runs or starts after it
  // goes, or once the session it checked for is replaced.
  const [checker, setChecker] = useState<ReturnType<typeof nameChecker>>();
  useEffect(() => {
    const made = nameChecker(agents, session, pubkey);
    setChecker(made);
    return made.stop;
  }, [agents, session, pubkey]);
  useEffect(() => {
    if (unnamed) checker?.want(said);
  }, [checker, said, unnamed]);
  return null;
}

/** Checks the agent's published profile for a name it gave itself. None is
 * checked yet when it starts, so a name given while the owner was elsewhere
 * is checked as soon as the agent shows with its first name. One check runs
 * at a time; the newest message that arrives meanwhile is checked once it
 * settles, and a message counts as checked only once its check succeeded. */
function nameChecker(agents: Agents, session: RelaySession, pubkey: string) {
  let alive = true;
  let running = false;
  let checked: { said: string | undefined } | undefined;
  let wanted: { said: string | undefined } | undefined;
  const run = () => {
    const next = wanted;
    if (!alive || running || !next) return;
    wanted = undefined;
    if (
      (checked && checked.said === next.said) ||
      agents.find(pubkey)?.name !== FIRST_AGENT_NAME
    )
      return;
    running = true;
    void refreshNames(agents, session, pubkey, () => alive).then((done) => {
      running = false;
      if (done) checked = next;
      run();
    });
  };
  return {
    want(said: string | undefined) {
      wanted = { said };
      run();
    },
    stop() {
      alive = false;
      wanted = undefined;
    },
  };
}

/** Each agent's name check under way, from any composer: one starts only
 * once the one before it finished, as the agent takes one change at a time. */
const nameAdoptions = new Map<string, Promise<unknown>>();

async function refreshNames(
  agents: Agents,
  session: RelaySession,
  pubkey: string,
  alive: () => boolean,
) {
  try {
    for (
      let earlier = nameAdoptions.get(pubkey);
      earlier;
      earlier = nameAdoptions.get(pubkey)
    )
      await earlier.catch(() => {});
    if (!alive() || session.lifetimeSignal.aborted) return false;
    const adopting = agents.adoptPublishedProfile(pubkey);
    nameAdoptions.set(pubkey, adopting);
    try {
      await adopting;
    } finally {
      if (nameAdoptions.get(pubkey) === adopting) nameAdoptions.delete(pubkey);
    }
    // A name the agent gave itself is listed now; its session's choices, if
    // that session lives on, show it even once this composer has closed.
    const listed = agents.find(pubkey)?.name;
    const renamed = listed !== undefined && listed !== FIRST_AGENT_NAME;
    if (session.lifetimeSignal.aborted || (!alive() && !renamed)) return false;
    await session.agentChoices.refresh(true, { fresh: true });
    return true;
  } catch (error) {
    console.warn("First agent name was not refreshed", error);
    return false;
  }
}
