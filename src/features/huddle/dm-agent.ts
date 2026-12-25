import { relayOrigin } from "../communities/destination";
import type { Agent, Agents, RegisteredAgentType } from "../agents/service";
import type { ChannelSummary } from "../relay/contracts";
import { viewerMember } from "../relay/membership";
import type { RelaySnapshot } from "../relay/service";
import type { HuddleDestination } from "./bridge";

function canHostVoice(
  agent: Agent,
  viewer: string,
  origin: string,
  types: readonly RegisteredAgentType[],
) {
  return (
    agent.owner === viewer &&
    agent.place === "here" &&
    !agent.executionBinding &&
    relayOrigin(agent.relay) === origin &&
    !agent.protection &&
    types.some(
      (type) =>
        type.key === agent.type && type.voice && (type.voiceReady?.() ?? true),
    )
  );
}

/** Only this device's owned, unprotected voice runtime can join a DM automatically. */
export function dmVoiceAgent(
  connection: RelaySnapshot,
  destination: HuddleDestination,
  agents: Pick<Agents, "snapshot" | "types">,
  channel?: ChannelSummary,
) {
  if (
    connection.status !== "ready" ||
    connection.cached ||
    connection.scope !== destination.scope ||
    connection.viewer !== destination.viewer
  )
    return undefined;
  const parent =
    channel ??
    connection.session.channels
      .list()
      .channels.find((item) => item.id === destination.channelId);
  if (
    parent?.channelType !== "dm" ||
    parent.archived ||
    parent.cached ||
    parent.readOnly ||
    parent.members?.length !== 2 ||
    !parent.members.includes(destination.viewer)
  )
    return undefined;
  const peer = parent.members.find((key) => key !== destination.viewer);
  const choices = connection.session.agentChoices.snapshot();
  if (!choices.selectable.some((agent) => agent.pubkey === peer))
    return undefined;
  const snapshot = agents.snapshot();
  if (snapshot.status !== "ready") return undefined;
  return snapshot.running.find(
    (agent) =>
      agent.pubkey === peer &&
      canHostVoice(
        agent,
        destination.viewer,
        relayOrigin(destination.relayUrl),
        agents.types(),
      ),
  );
}

/** These agents may answer a remote call only if the room's roster invites them. */
export function remoteVoiceParents(
  connection: RelaySnapshot,
  agents: Pick<Agents, "snapshot" | "types">,
) {
  const { scope, viewer, origin, session } = connection;
  if (
    connection.status !== "ready" ||
    connection.cached ||
    !scope ||
    !viewer ||
    !origin
  )
    return [];
  const snapshot = agents.snapshot();
  if (snapshot.status !== "ready") return [];
  const types = agents.types();
  const community = relayOrigin(origin);
  const selectable = new Set(
    session.agentChoices.snapshot().selectable.map((agent) => agent.pubkey),
  );
  const candidates = new Set(
    snapshot.running
      .filter(
        (agent) =>
          agent.type === "buzz.codex/codex" &&
          selectable.has(agent.pubkey) &&
          canHostVoice(agent, viewer, community, types),
      )
      .map((agent) => agent.pubkey),
  );
  if (!candidates.size) return [];
  return session.channels.list().channels.flatMap((parent) => {
    if (
      (parent.channelType !== "dm" && parent.channelType !== "solo") ||
      parent.archived ||
      parent.cached ||
      parent.pending ||
      parent.readOnly ||
      !parent.members?.includes(viewer) ||
      !viewerMember(parent, viewer) ||
      (parent.channelType === "dm" && parent.members.length !== 2)
    )
      return [];
    const voiceAgents = parent.members
      .filter((key) => key !== viewer && candidates.has(key))
      .sort();
    return voiceAgents.length ? [{ parent, voiceAgents }] : [];
  });
}
