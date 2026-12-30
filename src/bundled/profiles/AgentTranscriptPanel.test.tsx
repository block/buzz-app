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
type Roster = "idle" | "pending" | "verified" | "error";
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

/** An agent whose saved sessions are `rows`, in the owner's channel `list`. */
function setup(
  target: string,
  {
    scope: started = "thread",
    rows = [community, channel, thread],
    beside = "alpha",
    list = {},
    get,
    unfiltered = false,
    roster: state = "verified",
  }: {
    scope?: Scope;
    rows?: readonly ConversationRow[];
    beside?: string;
    list?: Partial<ChannelList>;
    /** A channel the relay session knows but does not list. */
    get?: ChannelList["channels"][number];
    /** The type lists sessions its owner can't read. */
    unfiltered?: boolean;
    /** How far the relay's own answer about the owner's channels is. */
    roster?: Roster;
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
  let live = {
    ...owner.session.live.snapshot(),
    roster: { state },
  };
  const subscribeList = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const session = {
    ...owner.session,
    live: {
      ...owner.session.live,
      snapshot: () => live,
      subscribe: subscribeList,
    },
    channels: {
      ...owner.session.channels,
      get: (id: string) => (get?.id === id ? get : undefined),
      list: () => channels,
      subscribeList,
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
  let agent = agentIn(started);
  function Activity({ conversation, initialTranscript }: AgentViewProps) {
    const readable = unfiltered
      ? rows
      : ownerRows(rows, ownerReads(relay, pubkey, viewer));
    const opened = useOpenedSession(
      readable,
      conversation,
      async () => undefined,
      undefined,
      (agent.config as { scope: Scope }).scope,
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
  const agents = {
    subscribe: subscribeList,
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
  const change = (apply: () => void) =>
    act(() => {
      apply();
      for (const listener of listeners) listener();
    });
  return {
    update: (next: Partial<ChannelList>) =>
      change(() => {
        channels = { ...channels, ...next };
      }),
    answer: (state: Roster) =>
      change(() => {
        live = { ...live, roster: { state } };
      }),
    rescope: (scope: Scope) =>
      change(() => {
        agent = agentIn(scope);
      }),
  };
}

it.each([
  ["shared", rowTranscript(pubkey, community)],
  ["channel", rowTranscript(pubkey, channel)],
  ["threaded", rowTranscript(pubkey, thread)],
  // As a working agent's own thread opens it.
  [
    "threaded",
    transcriptTarget({ agent: pubkey, channelId: "alpha", rootId: root }),
  ],
])(
  "keeps showing the %s session however its agent keeps sessions: %s",
  async (key, target) => {
    const { rescope } = setup(target);
    for (const scope of ["channel", "community", "thread"] as const) {
      expect(await screen.findByText(/^Transcript of/)).toHaveTextContent(
        `Transcript of ${key}`,
      );
      rescope(scope);
    }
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

it("reads a community session afresh only once the owner loses a channel", async () => {
  const { update } = setup(transcriptTarget({ agent: pubkey }), {
    scope: "community",
  });
  expect(await screen.findByText(/from alpha beta$/)).toBeVisible();
  const alpha = { id: "alpha", name: "Alpha" };
  const joined = { id: "joined", name: "Joined" };
  update({ channels: [joined, alpha, beta] });
  expect(screen.getByText(/from alpha beta$/)).toBeVisible();
  update({ channels: [joined, alpha] });
  expect(screen.getByText(/from joined alpha$/)).toBeVisible();
});

const saved = { id: "alpha", name: "Alpha", cached: true as const };
const beta = { id: "beta", name: "Beta" };
it.each([
  ["its channel", { channelId: "alpha" }, { list: { channels: [saved] } }],
  [
    "a public channel left and then previewed",
    { channelId: "alpha" },
    { list: { channels: [beta] }, get: { ...saved, readOnly: true } },
  ],
  [
    "a community session beside another channel",
    {},
    { list: { channels: [saved, beta] }, beside: "beta" },
  ],
  [
    "a session named by its key",
    { key: "timer" },
    { list: { channels: [saved] } },
  ],
] as const)(
  "shows nothing on a saved list's word, by %s",
  async (_, address, options) => {
    const { update, answer } = setup(
      transcriptTarget({ agent: pubkey, ...address }),
      {
        scope: "channelId" in address ? "thread" : "community",
        rows: [
          community,
          channel,
          { key: "timer", channelId: "", title: "Timer" },
        ],
        unfiltered: true,
        roster: "idle",
        ...options,
      },
    );
    expect(screen.getByText("Loading transcript…")).toBeVisible();
    answer("pending");
    expect(screen.getByText("Loading transcript…")).toBeVisible();
    // The relay's answer can leave a saved channel unconfirmed, as a failed
    // read does.
    for (const state of ["verified", "error"] as const) {
      answer(state);
      expect(screen.getByText(/right now\.$/)).toBeVisible();
    }
    expect(screen.queryByText(/^Transcript of/)).toBeNull();
    if ("get" in options) return;
    update({ channels: [{ id: "alpha", name: "Alpha" }, beta] });
    expect(await screen.findByText(/^Transcript of/)).toBeVisible();
  },
);
