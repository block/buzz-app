// One conversation's transcript of an agent this app runs, in a tab of its
// own beside that conversation. The agent's Activity section draws it.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { TranscriptFocus } from "../../features/agents/ActivityTranscript";
import { sessionScope } from "../../features/agent-harness/session-scope";
import { useAgent, useAgents } from "../../features/agents/react";
import { ownerReads } from "../../features/agents/reads";
import type { Agent, Agents } from "../../features/agents/service";
import { agentSections } from "../../features/agents/tabs";
import { TranscriptTab } from "../../features/agents/transcript-tab";
import type { Navigation } from "../../features/navigation/controller";
import { usePanelTabTitle } from "../../features/panels/PanelWorkspace";
import type { PanelOpening, PanelProps } from "../../features/panels/service";
import {
  claimProfileTranscript,
  moveProfileTranscript,
  profileActivityViewKey,
  profileTranscriptInvocation,
  profileTranscriptRequest,
  subscribeProfileTranscripts,
  transcriptAddress,
  transcriptTarget,
} from "../../features/profiles/target";
import { useRelayConnection } from "../../features/relay/react";
import type { RelayData } from "../../features/relay/service";
import {
  openedFrom,
  useConversationOpener,
  useTranscriptFocus,
} from "./transcript-opening";

/** How many conversations share a session of `agent`, when its type says. */
const scopeOf = (agent: Agent) => {
  const scope = (agent.config as { scope?: unknown } | undefined)?.scope;
  return scope === undefined ? undefined : sessionScope(scope);
};

const showsTranscripts = (agents: Agents, agent: Agent, viewer?: string) =>
  agent.owner === viewer &&
  !agent.unfinished &&
  agent.place !== "elsewhere" &&
  !!agents
    .types()
    .find((type) => type.key === agent.type)
    ?.tabs?.some((tab) => tab.role === "activity");

/** The transcript an opening of a profile's Activity asks for, when this app
 * can show it on its own. An opening that asks for none is the profile's. */
export function askedTranscript(
  agents: Agents,
  relay: RelayData,
  opening: PanelOpening,
): string | undefined {
  const { target } = opening;
  const pubkey = profileActivityViewKey(target);
  const connection = relay.snapshot();
  if (
    !pubkey ||
    connection.status !== "ready" ||
    profileTranscriptRequest(target) === undefined
  )
    return undefined;
  const agent = agents.find(pubkey);
  if (!agent || !showsTranscripts(agents, agent, connection.viewer))
    return undefined;
  const conversation = openedFrom(
    connection.session,
    opening,
    profileTranscriptInvocation(target),
  );
  const scope = conversation?.invocation ? "thread" : scopeOf(agent);
  const transcript = transcriptTarget({
    agent: pubkey,
    ...(scope !== "community" && { channelId: conversation?.channelId }),
    ...(scope !== "community" &&
      scope !== "channel" && { rootId: conversation?.rootId }),
  });
  moveProfileTranscript(target, transcript);
  return transcript;
}

/** How often `channels` has lost one. */
function useLosses(channels: readonly { id: string }[]) {
  const [seen, setSeen] = useState({ channels, losses: 0 });
  if (seen.channels === channels) return seen.losses;
  const ids = new Set(channels.map(({ id }) => id));
  const lost = seen.channels.some(({ id }) => !ids.has(id));
  const losses = seen.losses + Number(lost);
  setSeen({ channels, losses });
  return losses;
}

export function AgentTranscriptPanel({
  relay,
  agents,
  navigation,
  target,
  context,
  close,
}: PanelProps & {
  relay: RelayData;
  agents: Agents;
  navigation: Navigation;
}) {
  const connection = useRelayConnection(relay);
  const address = transcriptAddress(target);
  const pubkey = address?.agent ?? "";
  const { snapshot } = useAgents(agents);
  const owned = useAgent(agents, pubkey);
  const asked = useSyncExternalStore(subscribeProfileTranscripts, () =>
    profileTranscriptRequest(target),
  );
  const [focus, claimFocus] = useTranscriptFocus();
  const [opening, setOpening] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new opening is claimed.
  useEffect(() => {
    const claimed = claimProfileTranscript(target);
    if (claimed === undefined) return;
    setOpening(claimed);
    claimFocus(claimed);
  }, [asked, target]);
  const initialTranscript = useMemo(
    () => ({ opening, done: () => {} }),
    [opening],
  );
  const openConversation = useConversationOpener(connection, navigation);
  const channels =
    connection.status === "ready" ? connection.session.channels : undefined;
  // A community session is read from the conversation its tab is beside.
  const channelId = address?.channelId ?? context?.channelId;
  // The owner may lose the conversation while its tab stays open.
  const access = useSyncExternalStore(
    channels?.subscribeList ?? noSubscribe,
    () => {
      if (
        channelId &&
        ownerReads(relay, pubkey, owned?.agent.owner)?.ownerReadable(channelId)
      )
        return "readable";
      const status = channels?.list().status;
      return status === "idle" || status === "loading" ? "loading" : "lost";
    },
  );
  // A community session's turns come from many channels, so they are read
  // again once one of those is lost.
  const losses = useLosses(
    useSyncExternalStore(channels?.subscribeList ?? noSubscribe, () =>
      channels && !address?.channelId ? channels.list().channels : noChannels,
    ),
  );
  if (!address) return <Said>Unsupported transcript.</Said>;
  if (connection.status !== "ready")
    return <Said>Connect to a community to view this transcript.</Said>;
  if (access === "loading" || (!owned && snapshot.status === "loading"))
    return <Said>Loading transcript…</Said>;
  if (!owned || !showsTranscripts(agents, owned.agent, connection.viewer))
    return <Said>This agent isn’t on this device.</Said>;
  if (access === "lost" || !channelId)
    return <Said>You can’t read this conversation right now.</Said>;
  const { rootId } = address;
  const { name } = owned.agent;
  const section = agentSections({
    agents,
    agent: owned.agent,
    type: owned.type,
    memories: undefined,
    ...(!address.key && {
      conversation: {
        channelId,
        ...(rootId && { rootId }),
        // Where threads can have sessions of their own, only that one.
        ...(rootId && scopeOf(owned.agent) && { invocation: true as const }),
      },
    }),
    initialTranscript,
    close,
    openConversation,
  }).find((item) => item.value === "agent:activity");
  return (
    <TranscriptFocus.Provider value={focus}>
      <TranscriptTab value={{ name, address }}>
        <div
          className="p-4"
          key={`${connection.scope}:${connection.generation}:${target}:${losses}`}
        >
          <AgentTabName name={name} />
          {section?.render()}
        </div>
      </TranscriptTab>
    </TranscriptFocus.Provider>
  );
}

/** Names the tab until its transcript does. */
function AgentTabName({ name }: { name: string }) {
  usePanelTabTitle(name);
  return null;
}

const noSubscribe = () => () => {};
const noChannels: readonly { id: string }[] = [];

const Said = ({ children }: { children: string }) => (
  <p className="m-0 p-4 text-body-sm text-subtle">{children}</p>
);
