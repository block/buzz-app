// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Agent, Agents } from "../../../features/agents/service";
import type { ChannelMessage } from "../../../features/relay/contracts";
import type { RelaySession } from "../../../features/relay/session";
import { writeView } from "../../../shared/view-state";
import { FIRST_AGENT_NAME } from "../../bestie/onboarding";
import {
  AVATAR_OFFER_SCHEMA,
  avatarOfferRenderer,
  onboardingAccessory,
} from "./chat";
import { firstDmKey } from "../../../features/agents/first-dm";
import { useAgent } from "../../../features/agents/react";

// The picker as it behaves: Save writes the picture once, then waits for
// what follows a save and stays open, showing why, when that fails; saving
// again retries only what follows. Cancel closes having saved nothing.
const pictureWrites = vi.fn();
vi.mock("../AgentIdentityDialog", async () => {
  const { useState } = await import("react");
  return {
    AgentIdentityDialog: ({
      agent,
      onClose,
      onSaved,
    }: {
      agent: { name: string };
      onClose(): void;
      onSaved?(): unknown;
    }) => {
      const [error, setError] = useState("");
      const [written, setWritten] = useState(false);
      return (
        <div role="dialog" aria-label={`Change avatar for ${agent.name}`}>
          {error && <p>{error}</p>}
          <button
            type="button"
            onClick={async () => {
              if (!written) {
                pictureWrites();
                setWritten(true);
              }
              try {
                await onSaved?.();
                onClose();
              } catch (reason) {
                setError((reason as Error).message);
              }
            }}
          >
            Save
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      );
    },
  };
});
vi.mock("../../../features/messages/MessageMarkdown", () => ({
  MessageMarkdown: ({ row }: { row: { content: string } }) => (
    <p>{row.content}</p>
  ),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  pictureWrites.mockReset();
});

const viewer = "a".repeat(64);
const agent = "b".repeat(64);
const stranger = "d".repeat(64);
const scope = `https://test.example:${viewer}`;
const dm = "11111111-1111-4111-8111-111111111111";
const otherDm = "33333333-3333-4333-8333-333333333333";
const offerData = JSON.stringify({
  schema: AVATAR_OFFER_SCHEMA,
  version: "1",
  payload: {},
});

let ids = 0;
const row = (
  authorId: string,
  content: string,
  extra: Partial<ChannelMessage> = {},
) =>
  ({
    id: (++ids).toString(16).padStart(64, "0"),
    channelId: dm,
    authorId,
    content,
    createdAt: ids,
    ...extra,
  }) as unknown as ChannelMessage;
const offer = (content = "Want to pick an avatar for me?") =>
  row(agent, content, { messageData: offerData });

function fixture(
  rows: readonly ChannelMessage[] = [],
  { name = FIRST_AGENT_NAME, greeted = true, rollout = true } = {},
) {
  writeView(scope, firstDmKey, {
    agent,
    dm,
    ...(greeted ? { greeted: true } : {}),
  });
  let named: Agent = {
    key: agent,
    pubkey: agent,
    name,
    type: "test/hosted",
    relay: "https://test.example",
  } as unknown as Agent;
  // The provider's go-ahead after a saved avatar.
  const greet = vi.fn(async ({ solo }: { solo?: string }) => ({
    status: "started" as const,
    agent,
    solo,
  }));
  const listeners = new Set<() => void>();
  let inRollout = rollout;
  const types = [
    {
      key: "test/hosted",
      remote: { welcome: { greet, rollout: () => inRollout } },
    },
  ];
  // Lists the agent under its published name, as the service does.
  let published: string | undefined;
  let listedAgent = true;
  // One adoption at a time per agent, as the service's guard allows; each
  // lists the profile as it read it.
  let adopting = false;
  let hold: Promise<void> | undefined;
  const adopt = vi.fn(async () => {
    if (adopting) throw new Error("Wait for the agent's last change to finish");
    adopting = true;
    try {
      const read = published;
      await hold;
      if (read) named = { ...named, name: read } as Agent;
      act(() => {
        for (const listener of listeners) listener();
      });
    } finally {
      adopting = false;
    }
  });
  const agents = {
    find: (pubkey: string) =>
      pubkey === agent && listedAgent ? named : undefined,
    types: () => types,
    adoptPublishedProfile: adopt,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as Agents;
  let history: {
    status: string;
    rows: readonly ChannelMessage[];
    hasNewer: boolean;
    refreshing: boolean;
    freshness?: string;
  } = { status: "ready", rows, hasNewer: false, refreshing: false };
  const windowListeners = new Set<() => void>();
  const send = vi.fn(() => "e".repeat(64));
  // The composer's agent choices, read from the listing when refreshed.
  let choices = [{ pubkey: agent, name }];
  const choiceListeners = new Set<() => void>();
  const refreshChoices = vi.fn(async () => {
    choices = [{ pubkey: agent, name: named.name }];
    act(() => {
      for (const listener of choiceListeners) listener();
    });
  });
  const lifetime = new AbortController();
  // Making a channel current, as reading its window does.
  const ensure = vi.fn(() => () => {});
  const session = {
    scope,
    viewer,
    media: () => undefined,
    channels: {
      window: () => history,
      ensure,
      subscribeWindow: (_id: string, listener: () => void) => {
        windowListeners.add(listener);
        return () => windowListeners.delete(listener);
      },
    },
    lifetimeSignal: lifetime.signal,
    agentChoices: {
      refresh: refreshChoices,
      snapshot: () => choices,
      subscribe: (listener: () => void) => {
        choiceListeners.add(listener);
        return () => choiceListeners.delete(listener);
      },
    },
    messages: { send },
  } as unknown as RelaySession;
  const relay = { snapshot: () => ({ session, scope }) };
  const renderer = avatarOfferRenderer(
    agents,
    relay as unknown as Parameters<typeof avatarOfferRenderer>[1],
  );
  const Offer = renderer.component;
  const Accessory = onboardingAccessory(agents);
  return {
    agents,
    greet,
    send,
    session,
    renderer,
    adopt,
    refreshChoices,
    ensure,
    /** Holds the next profile reads until released, as a slow relay does. */
    holdReads() {
      let release = () => {};
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        hold = undefined;
        release();
      };
    },
    /** The agent listing not read yet, as just after launch. */
    unlist() {
      listedAgent = false;
    },
    relist() {
      listedAgent = true;
      act(() => {
        for (const listener of listeners) listener();
      });
    },
    /** The agent's name as Agents and the composer show it. */
    mountName: () => render(<Name agents={agents} />),
    /** The composer's agent picker, as its session's choices show it. */
    mountPicker: () => render(<Picker session={session} />),
    /** The relay session ending, as on sign-out. */
    retire: () => lifetime.abort(),
    /** The provider publishing a name the agent gave itself. */
    publish(name: string) {
      published = name;
    },
    /** The provider's account entering the rollout after the DM showed. */
    enterRollout() {
      inRollout = true;
      act(() => {
        for (const listener of listeners) listener();
      });
    },
    leaveRollout() {
      inRollout = false;
      act(() => {
        for (const listener of listeners) listener();
      });
    },
    rename(next: string) {
      named = { ...named, name: next } as Agent;
      act(() => {
        for (const listener of listeners) listener();
      });
    },
    /** The window changing without telling its listeners yet. */
    stale(state: Partial<typeof history>) {
      history = { ...history, ...state };
    },
    show(
      next: readonly ChannelMessage[],
      ready = true,
      state: Partial<typeof history> = {},
    ) {
      history = {
        ...history,
        freshness: "live",
        hasNewer: false,
        ...state,
        rows: next,
        status: ready ? "ready" : "loading",
      };
      act(() => {
        for (const listener of windowListeners) listener();
      });
    },
    /** The DM's history as the timeline draws it, each matching row through
     * the offer renderer. */
    mountRows: () =>
      render(
        <Rows
          rows={() => history.rows}
          subscribe={(listener) => {
            windowListeners.add(listener);
            return () => windowListeners.delete(listener);
          }}
          renderer={renderer}
          Offer={Offer}
        />,
      ),
    mountAccessory: (channelId = dm) => {
      const composer = (current: RelaySession) => (
        <Accessory
          session={current}
          scope={scope}
          channelId={channelId}
          canOpen={() => false}
          open={() => false}
        />
      );
      const view = render(composer(session));
      return Object.assign(view, {
        /** The same composer in a new session, as after reconnecting. */
        renew: () => view.rerender(composer({ ...session } as RelaySession)),
      });
    },
  };
}

function Picker({ session }: { session: RelaySession }) {
  const choices = session.agentChoices as unknown as {
    snapshot(): readonly { pubkey: string; name: string }[];
    subscribe(listener: () => void): () => void;
  };
  const shown = useSyncExternalStore(choices.subscribe, choices.snapshot);
  return (
    <ul aria-label="Agents">
      {shown.map((choice) => (
        <li key={choice.pubkey}>{choice.name}</li>
      ))}
    </ul>
  );
}

function Name({ agents }: { agents: Agents }) {
  return <p>{useAgent(agents, agent)?.agent?.name}</p>;
}

function Rows({
  rows,
  subscribe,
  renderer,
  Offer,
}: {
  rows(): readonly ChannelMessage[];
  subscribe(listener: () => void): () => void;
  renderer: ReturnType<typeof avatarOfferRenderer>;
  Offer: ReturnType<typeof avatarOfferRenderer>["component"];
}) {
  const shown = useSyncExternalStore(subscribe, rows);
  return (
    <ul>
      {shown.map((message) => (
        <li key={message.id} data-testid={message.id}>
          {renderer.matches(message) ? (
            <Offer message={message} canOpen={() => false} open={() => false} />
          ) : (
            message.content
          )}
        </li>
      ))}
    </ul>
  );
}

const choose = () => screen.queryAllByRole("button", { name: "Choose avatar" });
const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

it("draws the action only on an offer the first agent signed in the owner's greeted DM", () => {
  const plain = row(agent, "Want to pick an avatar for me?");
  const theirs = row(stranger, "Pick one", { messageData: offerData });
  const elsewhere = { ...offer(), channelId: otherDm };
  const signedByOther = { ...offer(), signerId: stranger };
  const forwarded = {
    ...offer(),
    forward: { snapshot: {}, note: "" },
  } as unknown as ChannelMessage;
  const otherSchema = row(agent, "Pick", {
    messageData: JSON.stringify({
      schema: "buzz:something-else",
      version: "1",
      payload: {},
    }),
  });
  const shows = (message: ChannelMessage, options = {}) => {
    localStorage.clear();
    const view = fixture([message], options).mountRows();
    const drawn = choose().length;
    view.unmount();
    return drawn;
  };
  expect(shows(offer())).toBe(1);
  for (const message of [
    plain,
    theirs,
    elsewhere,
    signedByOther,
    forwarded,
    otherSchema,
  ])
    expect(shows(message)).toBe(0);
  expect(shows(offer(), { greeted: false })).toBe(0);
  // A DM greeted while the rollout was on draws nothing once it is off.
  expect(shows(offer(), { rollout: false })).toBe(0);
});

it("offers the avatar once the rollout and the greeting arrive after the offer showed, and goes on only then", async () => {
  const made = offer();
  const f = fixture([made], { rollout: false, greeted: false });
  // A save from before whose go-ahead was cut off.
  writeView(scope, `onboarding-avatar.v1:${agent}`, {
    offer: made.id,
    step: "saved",
  });
  f.mountRows();
  expect(screen.getByText("Want to pick an avatar for me?")).toBeVisible();
  f.enterRollout();
  act(() => {
    writeView(scope, firstDmKey, { agent, dm });
  });
  expect(f.greet).not.toHaveBeenCalled();
  act(() => {
    writeView(scope, firstDmKey, { agent, dm, greeted: true });
  });
  await waitFor(() => expect(screen.getByText("Avatar saved.")).toBeVisible());
  expect(f.greet).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ pubkey: agent, solo: dm, afterAvatar: true }),
  );
});

it("draws Choose avatar on an offer that showed before the rollout reached the account", () => {
  const f = fixture([offer()], { rollout: false });
  f.mountRows();
  expect(choose()).toHaveLength(0);
  f.enterRollout();
  expect(choose()).toHaveLength(1);
});

it("lets the owner choose from the newest open offer, whether or not they named the agent, and through replies after it", async () => {
  const declined = row(viewer, "I'd rather not name you");
  const first = offer();
  const f = fixture([
    row(agent, "Hi! What should I call you?"),
    declined,
    first,
  ]);
  f.mountRows();
  // "Yes please" reaches the agent as a message; the offer's action stays.
  f.show([...f.session.channels.window(dm).rows, row(viewer, "Yes please")]);
  f.show([
    ...f.session.channels.window(dm).rows,
    row(agent, "Go ahead and pick one whenever you like."),
  ]);
  expect(choose()).toHaveLength(1);
  // A newer offer supersedes it.
  const second = offer("Here's the picker again.");
  f.show([...f.session.channels.window(dm).rows, second]);
  expect(within(screen.getByTestId(first.id)).queryByRole("button")).toBeNull();
  expect(
    within(screen.getByTestId(second.id)).getByRole("button", {
      name: "Choose avatar",
    }),
  ).toBeVisible();
  // While the DM loads, or shows a cached copy or one missing newer
  // messages, no offer can be told current.
  f.show(f.session.channels.window(dm).rows, false);
  expect(choose()).toHaveLength(0);
  for (const stale of [{ freshness: "cached" }, { hasNewer: true }]) {
    f.show(f.session.channels.window(dm).rows, true, stale);
    expect(choose()).toHaveLength(0);
  }
  f.show(f.session.channels.window(dm).rows);
  expect(choose()).toHaveLength(1);
});

it("checks the DM is still current when the owner chooses, opening nothing on a stale offer", async () => {
  const f = fixture([offer()]);
  f.mountRows();
  const button = screen.getByRole("button", { name: "Choose avatar" });
  // The window moves on before its listeners say so.
  f.stale({ hasNewer: true });
  await userEvent.click(button);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("on Save has the agent go on once, as its own turn, and never reopens a completed offer", async () => {
  const made = offer();
  const f = fixture([made]);
  const view = f.mountRows();
  await userEvent.click(screen.getByRole("button", { name: "Choose avatar" }));
  const picker = screen.getByRole("dialog", {
    name: `Change avatar for ${FIRST_AGENT_NAME}`,
  });
  await userEvent.click(within(picker).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(pictureWrites).toHaveBeenCalledOnce();
  expect(f.greet).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      pubkey: agent,
      community: "wss://test.example",
      solo: dm,
      afterAvatar: true,
    }),
  );
  expect(f.send).not.toHaveBeenCalled();
  expect(screen.getByText("Avatar saved.")).toBeVisible();
  expect(choose()).toHaveLength(0);
  // Reopened: still completed, nothing sent again.
  view.unmount();
  f.mountRows();
  expect(screen.getByText("Avatar saved.")).toBeVisible();
  expect(choose()).toHaveLength(0);
  expect(f.greet).toHaveBeenCalledOnce();
});

it("retries only the go-ahead after a saved picture, across a failure, a close and a reopen", async () => {
  const f = fixture([offer()]);
  f.greet.mockRejectedValueOnce(new Error("The connection dropped."));
  const view = f.mountRows();
  await userEvent.click(screen.getByRole("button", { name: "Choose avatar" }));
  const picker = screen.getByRole("dialog");
  await userEvent.click(within(picker).getByRole("button", { name: "Save" }));
  expect(
    await within(picker).findByText("The connection dropped."),
  ).toBeVisible();
  // Closed before trying again: the picker never opens again for this offer.
  f.greet.mockRejectedValueOnce(new Error("Still offline."));
  await userEvent.click(within(picker).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(f.greet).toHaveBeenCalledTimes(2));
  expect(choose()).toHaveLength(0);
  expect(await screen.findByText("Still offline.")).toBeVisible();
  // Reopened: the go-ahead is sent again once, as the same turn.
  view.unmount();
  f.mountRows();
  await waitFor(() => expect(screen.getByText("Avatar saved.")).toBeVisible());
  expect(f.greet).toHaveBeenCalledTimes(3);
  expect(pictureWrites).toHaveBeenCalledOnce();
  expect(f.send).not.toHaveBeenCalled();
});

it("lists a name the agent gave itself once its next message arrives in the open DM, and only while it is listed with its first name", async () => {
  const f = fixture([row(agent, "Hi! What should I call you?")]);
  f.mountAccessory();
  f.mountName();
  expect(await screen.findByText(FIRST_AGENT_NAME)).toBeVisible();
  f.show([
    ...f.session.channels.window(dm).rows,
    row(viewer, "Call yourself Pip"),
  ]);
  f.publish("Pip");
  f.show([
    ...f.session.channels.window(dm).rows,
    row(agent, "Pip it is, saved."),
  ]);
  expect(await screen.findByText("Pip")).toBeVisible();
  // The composer's choices read the new listing.
  await waitFor(() =>
    expect(f.refreshChoices).toHaveBeenCalledWith(true, { fresh: true }),
  );
  // Named now, a later profile isn't listed over it from here.
  f.publish("Pippa");
  f.show([
    ...f.session.channels.window(dm).rows,
    row(agent, "Want an avatar?"),
  ]);
  await settle();
  expect(screen.getByText("Pip")).toBeVisible();
});

it.each([
  ["already listed", false],
  ["listed late", true],
])(
  "shows the name the agent gave itself while its owner was elsewhere when the DM reopens with its reply loaded, %s",
  async (_, late) => {
    const f = fixture([
      row(agent, "Hi! What should I call you?"),
      row(viewer, "Call yourself Pip"),
      row(agent, "Pip it is, saved."),
    ]);
    f.publish("Pip");
    if (late) f.unlist();
    f.mountAccessory();
    f.mountName();
    if (late) f.relist();
    expect(await screen.findByText("Pip")).toBeVisible();
  },
);

it("shows a name the agent gave itself while the check on opening was still reading", async () => {
  const f = fixture([row(agent, "Hi! What should I call you?")]);
  const release = f.holdReads();
  f.mountAccessory();
  f.mountName();
  // The reply naming it arrives before the check on opening has read the
  // profile, which still shows the first name.
  f.publish("Pip");
  f.show([
    ...f.session.channels.window(dm).rows,
    row(viewer, "Call yourself Pip"),
    row(agent, "Pip it is, saved."),
  ]);
  await settle();
  release();
  expect(await screen.findByText("Pip")).toBeVisible();
});

it("shows the name in a new session whose check waited for the previous session's, with no further message", async () => {
  const f = fixture([
    row(agent, "Hi! What should I call you?"),
    row(viewer, "Call yourself Pip"),
    row(agent, "Pip it is, saved."),
  ]);
  const release = f.holdReads();
  const composer = f.mountAccessory();
  f.mountName();
  // The first session's check read the profile before it showed the name.
  f.publish("Pip");
  composer.renew();
  await settle();
  release();
  expect(await screen.findByText("Pip")).toBeVisible();
});

it.each([
  ["lives on", true],
  ["has ended", false],
])(
  "shows a name found after the composer closed in the picker while its session %s",
  async (_, live) => {
    const f = fixture([
      row(agent, "Hi! What should I call you?"),
      row(viewer, "Call yourself Pip"),
      row(agent, "Pip it is, saved."),
    ]);
    f.mountPicker();
    const picker = screen.getByRole("list", { name: "Agents" });
    expect(within(picker).getByText(FIRST_AGENT_NAME)).toBeVisible();
    f.publish("Pip");
    const release = f.holdReads();
    const composer = f.mountAccessory();
    composer.unmount();
    if (!live) f.retire();
    release();
    await settle();
    await settle();
    expect(
      within(picker).getByText(live ? "Pip" : FIRST_AGENT_NAME),
    ).toBeVisible();
  },
);

it("refreshes no choices once the composer closed and the agent's listing went while its check was reading", async () => {
  const f = fixture([
    row(agent, "Hi! What should I call you?"),
    row(viewer, "Call yourself Pip"),
    row(agent, "Pip it is, saved."),
  ]);
  f.publish("Pip");
  const release = f.holdReads();
  const composer = f.mountAccessory();
  composer.unmount();
  f.unlist();
  release();
  await settle();
  await settle();
  expect(f.refreshChoices).not.toHaveBeenCalled();
});

it.each(["the rollout turns off", "the composer closes"])(
  "checks no name and refreshes no choices once %s while the check on opening is still reading",
  async (ending) => {
    const f = fixture([row(agent, "Hi! What should I call you?")]);
    const release = f.holdReads();
    const composer = f.mountAccessory();
    f.mountName();
    f.publish("Pip");
    f.show([
      ...f.session.channels.window(dm).rows,
      row(agent, "Pip it is, saved."),
    ]);
    if (ending === "the rollout turns off") f.leaveRollout();
    else composer.unmount();
    release();
    await settle();
    await settle();
    expect(screen.getByText(FIRST_AGENT_NAME)).toBeVisible();
    expect(f.refreshChoices).not.toHaveBeenCalled();
  },
);

it("lists nothing new from a first DM greeted while the rollout was on, once it is off", () => {
  const f = fixture([row(agent, "Hi! What should I call you?")], {
    rollout: false,
  });
  f.mountAccessory();
  f.publish("Pip");
  f.show([
    ...f.session.channels.window(dm).rows,
    row(agent, "Pip it is, saved."),
  ]);
  expect(f.adopt).not.toHaveBeenCalled();
});

it.each([
  { case: "with the rollout off", options: { rollout: false }, at: dm },
  { case: "before the DM is greeted", options: { greeted: false }, at: dm },
  { case: "in another chat", options: {}, at: "other-channel" },
])("reads no channel from a composer $case", ({ options, at }) => {
  const f = fixture([row(agent, "Hi! What should I call you?")], options);
  f.mountAccessory(at);
  expect(f.ensure).not.toHaveBeenCalled();
});

it("reads the greeted first DM from its own composer", () => {
  const f = fixture([row(agent, "Hi! What should I call you?")]);
  f.mountAccessory();
  expect(f.ensure).toHaveBeenCalledWith(dm);
});
