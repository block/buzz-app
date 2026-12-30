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
  { key: "shared", channelId: "alpha", community: true, title: "" },
  { key: "timer", channelId: "", title: "Timer" },
  // Goose leaves its conversations' titles empty.
  { key: "channel", channelId: "alpha", title: "" },
  { key: "threaded", channelId: "alpha", root, title: "" },
  { key: "hidden", channelId: "secret" },
];

/** `target`'s tab beside alpha, for an agent that keeps `rows`. */
function setup(target: string, scope = "thread") {
  const { session } = createRelaySession(null);
  const listeners = new Set<() => void>();
  let list = {
    ...session.channels.list(),
    status: "ready",
    channels: [{ id: "alpha" }, { id: "beta" }],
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
      opened={useOpenedSession(
        rows,
        conversation,
        async () => undefined,
        undefined,
        scope as "thread",
      )}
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
    /** The owner loses every channel but `ids`. */
    keepChannels: (...ids: string[]) =>
      act(() => {
        list = { ...list, channels: ids.map((id) => ({ id })) };
        for (const listener of listeners) listener();
      }),
  };
}

it.each(["shared", "timer", "channel", "threaded"])(
  "shows only the %s session its tab names, until its channel is lost",
  (key) => {
    const row = rows.find((row) => row.key === key) as ConversationRow;
    const { keepChannels } = setup(transcriptTarget(rowAddress(pubkey, row)));
    expect(screen.getByText(/^Transcript of/)).toHaveTextContent(
      `Transcript of ${key}`,
    );
    expect(screen.queryByText("Recent conversations")).toBeNull();
    keepChannels();
    expect(screen.queryByText(/^Transcript of/)).toBeNull();
  },
);

it.each([
  [
    "a thread without its own session",
    { channelId: "alpha", rootId: "other" },
    "thread",
  ],
  ["a channel its owner can't read", { channelId: "secret" }, "thread"],
  ["a channel whose session is gone", { channelId: "beta" }, "community"],
])("shows no other transcript for %s", async (_, address, scope) => {
  setup(transcriptTarget({ agent: pubkey, ...address }), scope);
  expect(await screen.findByText(/right now\.$/)).toBeVisible();
  expect(screen.queryByText(/^Transcript of/)).toBeNull();
});

it.each([
  ["channel", "community"],
  ["shared", "channel"],
  ["threaded", "channel"],
])(
  "shows a saved %s session after its agent moves to %s scope",
  (key, scope) => {
    const row = rows.find((row) => row.key === key) as ConversationRow;
    setup(transcriptTarget(rowAddress(pubkey, row)), scope);
    expect(screen.getByText(/^Transcript of/)).toHaveTextContent(
      `Transcript of ${key}`,
    );
  },
);

it("reads a community session again once its owner loses another channel", () => {
  const { keepChannels } = setup(
    transcriptTarget({ agent: pubkey }),
    "community",
  );
  const before = screen.getByText(/^Transcript of/);
  keepChannels("alpha");
  expect(screen.getByText(/^Transcript of/)).not.toBe(before);
});
