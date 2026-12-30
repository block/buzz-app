// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  AgentConversations,
  type ConversationRow,
} from "../../features/agents/AgentConversations";
import { useOpenedSession } from "../../features/agents/OpenedConversation";
import type {
  Agent,
  Agents,
  AgentViewProps,
} from "../../features/agents/service";
import { rowAddress } from "../../features/agents/transcript-tab";
import type { Navigation } from "../../features/navigation/controller";
import { transcriptTarget } from "../../features/profiles/target";
import type { RelayData, RelaySnapshot } from "../../features/relay/service";
import { createRelaySession } from "../../features/relay/session";
import { AgentTranscriptPanel } from "./AgentTranscriptPanel";

afterEach(cleanup);

const viewer = "b".repeat(64);
const pubkey = "a".repeat(64);
const root = "c".repeat(64);
const rows: ConversationRow[] = [
  { key: "shared", channelId: "alpha", community: true },
  { key: "timer", channelId: "", title: "Timer" },
  { key: "channel", channelId: "alpha" },
  { key: "threaded", channelId: "alpha", root },
  { key: "hidden", channelId: "secret" },
];

/** `target`'s tab beside alpha, for an agent that keeps `rows`. */
function setup(target: string, scope = "thread") {
  const { session } = createRelaySession(null);
  const listeners = new Set<() => void>();
  let list = {
    ...session.channels.list(),
    status: "ready",
    channels: [{ id: "alpha", name: "Alpha" }],
  };
  const connection = {
    status: "ready",
    generation: 1,
    scope: `https://relay.example.test:${viewer}`,
    viewer,
    session: {
      ...session,
      channels: {
        ...session.channels,
        get: () => undefined,
        list: () => list,
        subscribeList: (listener: () => void) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
      },
    },
  } as unknown as RelaySnapshot;
  const agent = {
    key: pubkey,
    pubkey,
    name: "Tester",
    type: "tester",
    owner: viewer,
    place: "here",
    config: { scope },
  } as unknown as Agent;
  const Activity = ({ conversation, initialTranscript }: AgentViewProps) => (
    <AgentConversations
      harness="Tester"
      conversation={conversation}
      initialTranscript={initialTranscript}
      close={() => {}}
      opened={useOpenedSession(rows, conversation, async () => undefined)}
      rows={rows}
      status={() => undefined}
      empty="None."
      transcript={(row) => <p>Transcript of {row.key}</p>}
    />
  );
  const types = [
    {
      key: "tester",
      tabs: [
        { id: "a", title: "Activity", role: "activity", component: Activity },
      ],
    },
  ];
  const snapshot = { status: "ready", agents: [], teams: [] };
  render(
    <AgentTranscriptPanel
      relay={
        {
          snapshot: () => connection,
          subscribe: () => () => {},
        } as unknown as RelayData
      }
      agents={
        {
          subscribe: () => () => {},
          snapshot: () => snapshot,
          types: () => types,
          find: () => agent,
          configHistory: () => undefined,
          addedTabs: () => [],
        } as unknown as Agents
      }
      navigation={{} as Navigation}
      target={target}
      context={{ channelId: "alpha" } as never}
      close={() => {}}
    />,
  );
  return {
    leaveChannels: () =>
      act(() => {
        list = { ...list, channels: [] };
        for (const listener of listeners) listener();
      }),
  };
}

it.each(["shared", "timer", "channel", "threaded"])(
  "shows only the %s session its tab names, until its channel is lost",
  (key) => {
    const row = rows.find((row) => row.key === key) as ConversationRow;
    const { leaveChannels } = setup(transcriptTarget(rowAddress(pubkey, row)));
    expect(screen.getByText(/^Transcript of/)).toHaveTextContent(
      `Transcript of ${key}`,
    );
    expect(screen.queryByText("Recent conversations")).toBeNull();
    leaveChannels();
    expect(screen.queryByText(/^Transcript of/)).toBeNull();
  },
);

it.each([
  ["a thread without its own session", { channelId: "alpha", rootId: "other" }],
  ["a channel its owner can't read", { channelId: "secret" }],
])("shows no other transcript for %s", async (_, address) => {
  setup(transcriptTarget({ agent: pubkey, ...address }));
  expect(await screen.findByText(/right now\.$/)).toBeVisible();
  expect(screen.queryByText(/^Transcript of/)).toBeNull();
});
