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
import type {
  Agent,
  Agents,
  AgentViewProps,
} from "../../features/agents/service";
import { rowAddress } from "../../features/agents/transcript-tab";
import type { Navigation } from "../../features/navigation/controller";
import {
  openProfileTranscript,
  profileActivityViewTarget,
  transcriptTarget,
} from "../../features/profiles/target";
import type { RelayData, RelaySnapshot } from "../../features/relay/service";
import { createRelaySession } from "../../features/relay/session";
import { AgentTranscriptPanel, askedTranscript } from "./AgentTranscriptPanel";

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
  let losses = 0;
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
        accessLosses: () => losses,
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
  /** Like a type's own, it keeps the messages it read when it opened. */
  const Transcript = ({ of }: { of: string }) => {
    const [read] = useState(list.channels);
    return (
      <>
        <p>Transcript of {of}</p>
        {read.map(({ id }) => (
          <p key={id}>Message in {id}</p>
        ))}
      </>
    );
  };
  const Activity = ({ conversation, initialTranscript }: AgentViewProps) => (
    <AgentConversations
      harness="Tester"
      conversation={conversation}
      initialTranscript={initialTranscript}
      close={() => {}}
      opened={useOpenedSession(
        rows,
        // Goose looks in the channel too when a thread's session is gone.
        conversation && {
          channelId: conversation.channelId,
          ...(conversation.rootId && { rootId: conversation.rootId }),
        },
        async () => undefined,
        undefined,
        scope as "thread",
      )}
      rows={rows}
      status={() => undefined}
      empty="None."
      transcript={(row) => <Transcript of={row.key} />}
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
        losses++;
        list = { ...list, channels: ids.map((id) => ({ id })) };
        for (const listener of listeners) listener();
      }),
  };
}

it.each([
  ["shared", false],
  // Its owner's own, whatever is beside it.
  ["timer", true],
  ["channel", false],
  ["threaded", false],
])(
  "shows only the %s session its tab names; still shown once its channel is lost: %s",
  (key, stays) => {
    const row = rows.find((row) => row.key === key) as ConversationRow;
    const { keepChannels } = setup(transcriptTarget(rowAddress(pubkey, row)));
    expect(screen.getByText(/^Transcript of/)).toHaveTextContent(
      `Transcript of ${key}`,
    );
    expect(screen.queryByText("Recent conversations")).toBeNull();
    keepChannels();
    expect(!!screen.queryByText(/^Transcript of/)).toBe(stays);
  },
);

it.each([
  [
    "a thread whose session is gone while its channel's remains",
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
  expect(screen.getByText("Message in beta")).toBeVisible();
  keepChannels("alpha");
  expect(screen.queryByText("Message in beta")).toBeNull();
  expect(screen.getByText("Message in alpha")).toBeVisible();
});

it.each([
  ["opens a local agent's transcript in its own tab", undefined, true],
  ["leaves a hosted agent's to its profile", {}, false],
])("%s", (_, remote, own) => {
  const target = profileActivityViewTarget(pubkey) ?? "";
  openProfileTranscript(target, () => true);
  const { session } = createRelaySession(null);
  const asked = askedTranscript(
    {
      find: () => ({
        type: "tester",
        owner: viewer,
        place: "here",
        config: {},
      }),
      types: () => [{ key: "tester", remote, tabs: [{ role: "activity" }] }],
    } as unknown as Agents,
    {
      snapshot: () => ({ status: "ready", viewer, session }),
    } as unknown as RelayData,
    { channelId: "alpha", target } as never,
  );
  expect(!!asked).toBe(own);
});
