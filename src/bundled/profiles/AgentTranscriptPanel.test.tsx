// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import {
  AgentConversations,
  type ConversationRow,
} from "../../features/agents/AgentConversations";
import { useOpenedSession } from "../../features/agents/OpenedConversation";
import { ownerRows } from "../../features/agents/owner-view";
import { ownerReads } from "../../features/agents/reads";
import type {
  Agent,
  Agents,
  AgentViewProps,
} from "../../features/agents/service";
import type { Navigation } from "../../features/navigation/controller";
import { PanelSubviewHost } from "../../features/panels/PanelSubview";
import { transcriptTarget } from "../../features/profiles/target";
import type { ChannelList } from "../../features/relay/contracts";
import type { RelayData, RelaySnapshot } from "../../features/relay/service";
import { createRelaySession } from "../../features/relay/session";
import { AgentTranscriptPanel, rowTranscript } from "./AgentTranscriptPanel";

afterEach(cleanup);

const viewer = "b".repeat(64);
const pubkey = "a".repeat(64);
const root = "c".repeat(64);
const community = {
  key: "shared",
  channelId: "",
  community: true,
} satisfies ConversationRow;
const channel = { key: "channel", channelId: "alpha" };
const thread = { key: "threaded", channelId: "alpha", root };
const hidden = { key: "hidden", channelId: "secret" };

type Scope = "thread" | "channel" | "community";
const agentIn = (scope: Scope) =>
  ({
    key: pubkey,
    pubkey,
    name: "Tester",
    type: "tester",
    owner: viewer,
    place: "here",
    config: { scope },
  }) as unknown as Agent;

/** An agent whose saved sessions are `rows`, in the owner's `channels`. */
function setup(
  target: string,
  {
    scope = "thread",
    rows = [community, channel, thread],
    beside = "alpha",
    list = {},
    unfiltered = false,
  }: {
    scope?: Scope;
    rows?: readonly ConversationRow[];
    beside?: string;
    list?: Partial<ChannelList>;
    /** The type lists sessions its owner can't read. */
    unfiltered?: boolean;
  } = {},
) {
  const owner = createRelaySession(null);
  const listeners = new Set<() => void>();
  let channels = {
    ...owner.session.channels.list(),
    status: "ready",
    channels: [
      { id: "alpha", name: "Alpha" },
      { id: "beta", name: "Beta" },
    ],
    ...list,
  } as ChannelList;
  const session = {
    ...owner.session,
    channels: {
      ...owner.session.channels,
      get: undefined,
      list: () => channels,
      subscribeList: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
  };
  const connection = {
    status: "ready",
    generation: 1,
    scope: `https://relay.example.test:${viewer}`,
    viewer,
    session,
  } as unknown as RelaySnapshot;
  const relay = {
    snapshot: () => connection,
    subscribe: () => () => {},
  } as unknown as RelayData;
  /** A session's turns, each read once from the channels readable then. */
  function Turns({ row }: { row: ConversationRow }) {
    const [read] = useState(() =>
      channels.channels.map(({ id }) => id).join(" "),
    );
    return (
      <p>
        Transcript of {row.key}
        {row.community && `, from ${read}`}
      </p>
    );
  }
  function Activity({ conversation, initialTranscript }: AgentViewProps) {
    const readable = unfiltered
      ? rows
      : ownerRows(rows, ownerReads(relay, pubkey, viewer));
    const opened = useOpenedSession(
      readable,
      // As Goose does, a community agent answers with its one session even
      // when a thread's own is asked for.
      conversation && scope === "community"
        ? { channelId: conversation.channelId }
        : conversation,
      async () => undefined,
      undefined,
      scope,
    );
    return (
      <AgentConversations
        harness="Tester"
        conversation={conversation}
        initialTranscript={initialTranscript}
        close={() => {}}
        opened={opened}
        rows={readable}
        status={() => undefined}
        empty="None."
        transcript={(row) => <Turns row={row} />}
      />
    );
  }
  const types = [
    {
      key: "tester",
      tabs: [
        { id: "a", title: "Activity", role: "activity", component: Activity },
      ],
    },
  ];
  const snapshot = { status: "ready", agents: [], teams: [] };
  const agent = agentIn(scope);
  const agents = {
    subscribe: () => () => {},
    snapshot: () => snapshot,
    types: () => types,
    find: () => agent,
    configHistory: () => undefined,
    addedTabs: () => [],
  } as unknown as Agents;
  render(
    <PanelSubviewHost close={() => {}}>
      <AgentTranscriptPanel
        relay={relay}
        agents={agents}
        navigation={{} as Navigation}
        target={target}
        context={{ channelId: beside } as never}
        close={() => {}}
      />
    </PanelSubviewHost>,
  );
  return {
    update: (next: Partial<ChannelList>) =>
      act(() => {
        channels = { ...channels, ...next };
        for (const listener of listeners) listener();
      }),
  };
}

it.each([
  ["thread", "shared"],
  ["thread", "channel"],
  ["thread", "threaded"],
  ["channel", "shared"],
  ["channel", "channel"],
  ["channel", "threaded"],
  ["community", "shared"],
  ["community", "channel"],
  ["community", "threaded"],
] as const)(
  "opens the chosen session of an agent now scoped to its %s: %s",
  async (scope, key) => {
    const row = [community, channel, thread].find((row) => row.key === key);
    if (!row) throw new Error(`No session ${key}`);
    setup(rowTranscript(agentIn(scope), row), { scope });
    expect(await screen.findByText(/^Transcript of/)).toHaveTextContent(
      `Transcript of ${key}`,
    );
  },
);

it.each([
  [
    "a session's key with another channel",
    { channelId: "alpha", key: "hidden" },
  ],
  ["a session's key alone", { key: "hidden" }],
  ["only the conversation it is beside", {}],
  ["the conversation", { channelId: "secret" }],
])(
  "shows nothing of a channel the owner can't read, by %s",
  async (_, address) => {
    setup(transcriptTarget({ agent: pubkey, ...address }), {
      rows: [hidden],
      unfiltered: true,
      beside: "secret",
    });
    expect(await screen.findByText(/right now\.$/)).toBeVisible();
    expect(screen.queryByText(/^Transcript of/)).toBeNull();
  },
);

it("reads a community session afresh once the owner loses a channel", async () => {
  const { update } = setup(transcriptTarget({ agent: pubkey }), {
    scope: "community",
  });
  expect(await screen.findByText(/from alpha beta$/)).toBeVisible();
  update({ channels: [{ id: "alpha", name: "Alpha" }] });
  expect(await screen.findByText(/from alpha$/)).toBeVisible();
});

it("waits for the relay before a saved channel's transcript shows", async () => {
  const saved = [{ id: "alpha", name: "Alpha", cached: true as const }];
  const target = transcriptTarget({ agent: pubkey, channelId: "alpha" });
  const { update } = setup(target, { list: { channels: saved } });
  expect(screen.getByText("Loading transcript…")).toBeVisible();
  // Offline, the saved list is all there is.
  update({ status: "error" });
  expect(await screen.findByText("Transcript of channel")).toBeVisible();
  update({ status: "ready", channels: [] });
  expect(screen.queryByText(/^Transcript of/)).toBeNull();
});
