// One conversation's transcript of an agent this app runs, in a tab of its
// own beside that conversation. The agent's Activity section draws it.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { TranscriptFocus } from "../../features/agents/ActivityTranscript";
import type { ConversationRow } from "../../features/agents/AgentConversations";
import { sessionScope } from "../../features/agent-harness/session-scope";
import { useAgent, useAgents } from "../../features/agents/react";
import { ownerReads } from "../../features/agents/reads";
import type { Agent, Agents } from "../../features/agents/service";
import { agentSections } from "../../features/agents/tabs";
import {
  rowChannel,
  TranscriptTab,
} from "../../features/agents/transcript-tab";
import type { Navigation } from "../../features/navigation/controller";
import { SubviewTab } from "../../features/panels/PanelSubview";
import { usePanelTabTitle } from "../../features/panels/PanelWorkspace";
import type { PanelOpening, PanelProps } from "../../features/panels/service";
import {
  claimProfileTranscript,
  profileActivityViewKey,
  profileTranscriptInvocation,
  profileTranscriptRequest,
  subscribeProfileTranscripts,
  type TranscriptAddress,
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

const showsTranscripts = (agents: Agents, agent: Agent, viewer: string) =>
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
  { target, channelId, rootId }: PanelOpening,
): string | undefined {
  const pubkey = profileActivityViewKey(target);
  const connection = relay.snapshot();
  if (
    !pubkey ||
    connection.status !== "ready" ||
    profileTranscriptRequest(target) === undefined
  )
    return undefined;
  const agent = agents.find(pubkey);
  if (!agent || !showsTranscripts(agents, agent, connection.viewer ?? ""))
    return undefined;
  const conversation = openedFrom(
    connection.session,
    { channelId, ...(rootId && { rootId }) },
    profileTranscriptInvocation(target),
  );
  if (!conversation) return undefined;
  const scope = conversation.invocation ? "thread" : scopeOf(agent);
  return transcriptTarget({
    agent: pubkey,
    ...(scope !== "community" && { channelId: conversation.channelId }),
    ...(scope !== "community" &&
      scope !== "channel" && { rootId: conversation.rootId }),
    exact: conversation.invocation,
  });
}

/** The address of a listed session's transcript: its own place, however the
 * agent keeps its sessions now, or its row when it has none. */
export const rowTranscript = (agent: string, row: ConversationRow) =>
  transcriptTarget({
    agent,
    channelId: rowChannel(row),
    rootId: row.root,
    exact: true,
    ...(row.title && { key: row.key }),
  });

/** Whether an agent keeping its sessions by `scope` keeps one at the address,
 * so its conversation leads to it. */
const leadsTo = (
  scope: ReturnType<typeof scopeOf>,
  { channelId, rootId, exact, key }: TranscriptAddress,
) =>
  key === undefined &&
  (exact ||
    (channelId
      ? scope !== "community" && !(rootId && scope === "channel")
      : scope === "community"));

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
  const session =
    connection.status === "ready" ? connection.session : undefined;
  const { rootId, exact, key } = address ?? {};
  // A community session has no channel of its own: it is read from the one
  // its tab is beside.
  const channelId =
    address?.channelId ?? (key === undefined ? context?.channelId : undefined);
  const subscribeList = session?.channels.subscribeList ?? noSubscribe;
  // A saved list reads as ready too: only the roster read says when the relay
  // has answered.
  const answered = useSyncExternalStore(
    session?.live.subscribe ?? noSubscribe,
    () => {
      const state = session?.live.snapshot().roster.state;
      return state !== undefined && state !== "idle" && state !== "pending";
    },
  );
  // The owner may lose the conversation while its tab stays open.
  const access = useSyncExternalStore(subscribeList, () => {
    if (!session) return "loading";
    const { status, channels } = session.channels.list();
    // Without a channel of its own, a session holds turns of many.
    const read = address?.channelId
      ? channels.filter(({ id }) => id === channelId)
      : channels;
    const beside = channelId ? session.channels.get?.(channelId) : undefined;
    // A saved channel may since have been lost, and the relay's answer can
    // leave it unconfirmed.
    if (beside?.cached || read.some(({ cached }) => cached))
      return answered ? "lost" : "loading";
    const readable = channelId
      ? ownerReads(relay, pubkey, owned?.agent.owner)?.ownerReadable(channelId)
      : status === "ready" || channels.length > 0;
    if (readable) return "readable";
    return status === "idle" || status === "loading" ? "loading" : "lost";
  });
  // Turns of many channels are each checked as they are read, so they are
  // read afresh once one of those is lost.
  const losses = useLosses(
    useSyncExternalStore(subscribeList, () =>
      session && !address?.channelId
        ? session.channels.list().channels
        : noChannels,
    ),
  );
  if (!address) return <Said>Unsupported transcript.</Said>;
  if (connection.status !== "ready")
    return <Said>Connect to a community to view this transcript.</Said>;
  if (!owned && snapshot.status === "loading")
    return <Said>Loading transcript…</Said>;
  if (!owned || !showsTranscripts(agents, owned.agent, connection.viewer ?? ""))
    return <Said>This agent isn’t on this device.</Said>;
  if (access !== "readable")
    return (
      <Said>
        {access === "loading"
          ? "Loading transcript…"
          : "You can’t read this conversation right now."}
      </Said>
    );
  const leads = leadsTo(scopeOf(owned.agent), address);
  const section = agentSections({
    agents,
    agent: owned.agent,
    type: owned.type,
    memories: undefined,
    ...(channelId &&
      leads && {
        conversation: {
          channelId,
          ...(rootId && { rootId }),
          ...(rootId && exact && { invocation: true as const }),
        },
      }),
    initialTranscript,
    close,
    openConversation,
  }).find((item) => item.value === "agent:activity");
  return (
    <TranscriptFocus.Provider value={focus}>
      <TranscriptTab value={{ row: leads ? undefined : address }}>
        <SubviewTab value={{ name: owned.agent.name }}>
          <div
            className="p-4"
            key={`${connection.scope}:${connection.generation}:${target}:${losses}`}
          >
            <AgentTabName name={owned.agent.name} />
            {section?.render()}
          </div>
        </SubviewTab>
      </TranscriptTab>
    </TranscriptFocus.Provider>
  );
}

/** Names the tab until its transcript does, or for a type that draws its
 * Activity without one. */
function AgentTabName({ name }: { name: string }) {
  usePanelTabTitle(name);
  return null;
}

const noSubscribe = () => () => {};
const noChannels: readonly { id: string }[] = [];

const Said = ({ children }: { children: string }) => (
  <p className="m-0 p-4 text-body-sm text-subtle">{children}</p>
);
