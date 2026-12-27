// @vitest-environment jsdom
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type {
  Agent,
  Agents,
  AgentsSnapshot,
  RegisteredAgentType,
  SessionUsage,
} from "../../features/agents/service";
import { ComposerMenuRow } from "../../features/conversation/ComposerMenuRow";
import type { Navigation } from "../../features/navigation/controller";
import type { RelayData } from "../../features/relay/service";
import {
  MenuPopup,
  MenuRoot,
  MenuTrigger,
} from "../../shared/design-system/ui/Menu";
import { agentTarget } from "../agents/routes";
import { todayStore } from "./today";
import {
  type AgentRelayLookup,
  SHOWN_AGENTS,
  TodaySpend,
  TodaySpendRow,
} from "./TodaySpend";

afterEach(cleanup);

const agent = (
  name: string,
  overrides: Partial<
    Pick<Agent, "pubkey" | "owner" | "relay" | "picture">
  > = {},
): Agent => {
  const pubkey =
    overrides.pubkey ??
    Array.from(name, (ch) => ch.charCodeAt(0).toString(16).padStart(2, "0"))
      .join("")
      .padEnd(64, "0")
      .slice(0, 64);
  const relay = overrides.relay ?? "wss://relay.example.com";
  return {
    key: `${relay}:${pubkey}`,
    pubkey,
    name,
    type: "buzz.claude-code/claude",
    owner: overrides.owner ?? "f".repeat(64),
    relay,
    place: "here",
    config: {},
    ...(overrides.picture !== undefined ? { picture: overrides.picture } : {}),
  } as unknown as Agent;
};

/** One request today that the harness priced itself, or left unpriced. */
const session = (id: string, usd?: number): SessionUsage => {
  const at = new Date().setMinutes(0, 0, 0);
  return {
    id,
    revision: id,
    gaps: [],
    startedAt: at,
    lastAt: at,
    observations: [
      {
        at,
        model: "example-unpriced-model",
        tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
        ...(usd !== undefined ? { cost: { usd, source: "test" } } : {}),
      },
    ],
  };
};

function host(
  agents: Agent[],
  usage: (agent: Agent) => readonly SessionUsage[],
): Agents {
  const snapshot = {
    status: "ready",
    agents,
    running: agents,
  } as unknown as AgentsSnapshot;
  const types = [
    {
      key: "buzz.claude-code/claude",
      title: "Claude",
      usage: async (agent: Agent) => usage(agent),
    },
  ] as unknown as RegisteredAgentType[];
  return {
    snapshot: () => snapshot,
    types: () => types,
    subscribe: () => () => {},
  } as unknown as Agents;
}

function fakeRelay(
  media: (url: string, size: "small") => string | undefined,
  profiles: ReadonlyMap<string, { picture?: string }> = new Map(),
): RelayData {
  const snapshot = {
    status: "ready",
    generation: 1,
    session: {
      media,
      profiles: {
        snapshot: () => profiles,
        subscribe: () => () => {},
      },
    },
  };
  return {
    snapshot: () => snapshot,
    subscribe: () => () => {},
  } as unknown as RelayData;
}

const noopOpen = () =>
  vi.fn<Navigation["open"]>(async () => ({ status: "opened" }));

it("shows today's total, each agent's share, and navigates to Usage or an agent", async () => {
  const user = userEvent.setup();
  const open = noopOpen();
  const openUsage = vi.fn();
  const pixel = agent("Pixel", {
    pubkey: "a".repeat(64),
    owner: "1".repeat(64),
    relay: "wss://alpha.example.org",
  });
  const fizz = agent("Fizz", {
    pubkey: "b".repeat(64),
    owner: "2".repeat(64),
    relay: "wss://beta.example.org",
  });
  const spend = new Map([
    ["Pixel", 2.9],
    ["Fizz", 1.38],
  ]);
  const store = todayStore(
    host([pixel, fizz], (entry) => [
      session(entry.name, spend.get(entry.name)),
    ]),
  );
  render(<TodaySpend store={store} open={open} openUsage={openUsage} />);
  await user.click(
    await screen.findByRole("button", {
      name: "Estimated agent spend today: $4.28",
    }),
  );
  const list = await screen.findByRole("list", { name: "By agent" });
  const buttons = within(list).getAllByRole("button");
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
    "Pixel, $2.90. Open in Agents",
    "Fizz, $1.38. Open in Agents",
  ]);

  await user.click(
    within(list).getByRole("button", { name: "Fizz, $1.38. Open in Agents" }),
  );
  expect(open).toHaveBeenCalledWith({
    ...agentTarget(fizz.pubkey),
    scope: { viewer: fizz.owner, communityOrigin: "https://beta.example.org" },
  });
  await waitFor(() =>
    expect(screen.queryByRole("list", { name: "By agent" })).toBeNull(),
  );

  await user.click(
    screen.getByRole("button", {
      name: "Estimated agent spend today: $4.28",
    }),
  );
  await user.click(await screen.findByRole("button", { name: "Open Usage" }));
  expect(openUsage).toHaveBeenCalledOnce();
});

it("resolves each agent's picture through its own community session media", async () => {
  const user = userEvent.setup();
  const alphaUrl = "https://alpha.example.org/media/alpha.png";
  const betaUrl = "https://beta.example.org/media/beta.png";
  const alphaAgent = agent("Nova", {
    pubkey: "a".repeat(64),
    relay: "wss://alpha.example.org",
    picture: alphaUrl,
  });
  const betaAgent = agent("Kestrel", {
    pubkey: "b".repeat(64),
    relay: "wss://beta.example.org",
    picture: betaUrl,
  });
  const noPicAgent = agent("Quill", {
    pubkey: "c".repeat(64),
    relay: "wss://alpha.example.org",
  });
  const unattachedAgent = agent("Flint", {
    pubkey: "d".repeat(64),
    relay: "wss://gamma.example.org",
    picture: "https://gamma.example.org/media/flint.png",
  });

  const alphaMedia = vi.fn(
    (url: string, size: "small") =>
      `https://proxy.example/alpha?u=${encodeURIComponent(url)}&size=${size}`,
  );
  const betaMedia = vi.fn(
    (url: string, size: "small") =>
      `https://proxy.example/beta?u=${encodeURIComponent(url)}&size=${size}`,
  );
  const alphaRelay = fakeRelay(alphaMedia);
  const betaRelay = fakeRelay(
    betaMedia,
    new Map([
      [
        betaAgent.pubkey,
        { picture: "https://beta.example.org/media/beta-profile.png" },
      ],
    ]),
  );
  const relayOf: AgentRelayLookup = (entry) =>
    entry.relay === "wss://alpha.example.org"
      ? alphaRelay
      : entry.relay === "wss://beta.example.org"
        ? betaRelay
        : undefined;

  const store = todayStore(
    host([alphaAgent, betaAgent, noPicAgent, unattachedAgent], (entry) => [
      session(entry.name, 1),
    ]),
  );
  render(
    <TodaySpend
      store={store}
      open={noopOpen()}
      openUsage={vi.fn()}
      relayOf={relayOf}
    />,
  );
  await user.click(
    await screen.findByRole("button", { name: /Estimated agent spend/ }),
  );
  const list = await screen.findByRole("list", { name: "By agent" });
  const rowFor = (name: string) =>
    within(list).getByRole("button", {
      name: `${name}, $1.00. Open in Agents`,
    });

  expect(alphaMedia).toHaveBeenCalledWith(alphaUrl, "small");
  expect(betaMedia).toHaveBeenCalledWith(
    "https://beta.example.org/media/beta-profile.png",
    "small",
  );
  expect(rowFor("Nova").querySelector("img")?.getAttribute("src")).toBe(
    `https://proxy.example/alpha?u=${encodeURIComponent(alphaUrl)}&size=small`,
  );
  expect(rowFor("Kestrel").querySelector("img")?.getAttribute("src")).toBe(
    `https://proxy.example/beta?u=${encodeURIComponent("https://beta.example.org/media/beta-profile.png")}&size=small`,
  );
  // No picture and remote URLs without a session resolver never mount raw URLs.
  expect(rowFor("Quill").querySelector("img")).toBeNull();
  expect(rowFor("Flint").querySelector("img")).toBeNull();
});

it("opens an agent from the keyboard in the popover and closes it", async () => {
  const user = userEvent.setup();
  const open = noopOpen();
  const nova = agent("Nova", {
    pubkey: "c".repeat(64),
    owner: "3".repeat(64),
    relay: "wss://alpha.example.org",
  });
  const store = todayStore(host([nova], () => [session("s", 3.5)]));
  render(<TodaySpend store={store} open={open} openUsage={vi.fn()} />);

  const trigger = await screen.findByRole("button", {
    name: "Estimated agent spend today: $3.50",
  });
  trigger.focus();
  await user.keyboard("{Enter}");
  const row = await screen.findByRole("button", {
    name: "Nova, $3.50. Open in Agents",
  });
  row.focus();
  await user.keyboard("{Enter}");

  expect(open).toHaveBeenCalledWith({
    ...agentTarget(nova.pubkey),
    scope: { viewer: nova.owner, communityOrigin: "https://alpha.example.org" },
  });
  await waitFor(() =>
    expect(screen.queryByRole("list", { name: "By agent" })).toBeNull(),
  );
});

it("navigates agent rows with menu keyboard controls in TodaySpendRow", async () => {
  const user = userEvent.setup();
  const open = noopOpen();
  const openUsage = vi.fn();
  const first = agent("Nova", {
    pubkey: "a".repeat(64),
    owner: "1".repeat(64),
    relay: "wss://alpha.example.org",
    picture: "https://alpha.example.org/media/nova.png",
  });
  const second = agent("Kestrel", {
    pubkey: "b".repeat(64),
    owner: "2".repeat(64),
    relay: "wss://beta.example.org",
  });
  const alphaRelay = fakeRelay(
    (url, size) =>
      `https://proxy.example/m?u=${encodeURIComponent(url)}&s=${size}`,
  );
  const store = todayStore(
    host([first, second], (entry) => [
      session(entry.name, entry.name === "Nova" ? 5 : 2),
    ]),
  );
  await store.refresh();

  render(
    <MenuRoot defaultOpen>
      <MenuTrigger render={<button type="button">More tools</button>} />
      <MenuPopup>
        <TodaySpendRow
          store={store}
          open={open}
          openUsage={openUsage}
          relayOf={(entry) =>
            entry.relay === "wss://alpha.example.org" ? alphaRelay : undefined
          }
          Row={ComposerMenuRow}
        />
      </MenuPopup>
    </MenuRoot>,
  );

  const todayItem = await screen.findByRole("menuitem", { name: /^Today/ });
  await user.hover(todayItem);

  const novaItem = await screen.findByRole("menuitem", {
    name: "Nova, $5.00. Open in Agents",
  });
  const kestrelItem = screen.getByRole("menuitem", {
    name: "Kestrel, $2.00. Open in Agents",
  });
  const usageItem = screen.getByRole("menuitem", { name: "Open Usage" });
  expect(novaItem.querySelector("img")?.getAttribute("src")).toBe(
    `https://proxy.example/m?u=${encodeURIComponent("https://alpha.example.org/media/nova.png")}&s=small`,
  );

  novaItem.focus();
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(kestrelItem);
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(usageItem);
  await user.keyboard("{ArrowUp}{Enter}");

  expect(open).toHaveBeenCalledWith({
    ...agentTarget(second.pubkey),
    scope: {
      viewer: second.owner,
      communityOrigin: "https://beta.example.org",
    },
  });
});

it("marks a total that some unknown cost leaves out, and an unknown agent", async () => {
  const user = userEvent.setup();
  const store = todayStore(
    host([agent("Pixel"), agent("Fizz")], (entry) => [
      session(entry.name, entry.name === "Pixel" ? 1 : undefined),
    ]),
  );
  render(<TodaySpend store={store} open={noopOpen()} openUsage={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", {
      name: "Estimated agent spend today: about $1.00",
    }),
  );
  expect(
    screen.getByRole("button", { name: "Fizz, unknown. Open in Agents" }),
  ).toBeTruthy();
});

it("lists the costliest agents, and points to Usage for the rest", async () => {
  const user = userEvent.setup();
  const names = Array.from(
    { length: SHOWN_AGENTS + 2 },
    (_, index) => `Agent ${index + 1}`,
  );
  const store = todayStore(
    host(
      names.map((name) => agent(name)),
      (entry) => [session(entry.name, 10 - names.indexOf(entry.name))],
    ),
  );
  render(<TodaySpend store={store} open={noopOpen()} openUsage={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Estimated agent spend/ }),
  );
  expect(screen.getAllByRole("listitem")).toHaveLength(SHOWN_AGENTS + 1);
  expect(screen.getByText("2 more")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open Usage" })).toBeTruthy();
});

it("shows $0.00 and footer without an empty list when no agent ran today", async () => {
  const user = userEvent.setup();
  const store = todayStore(host([agent("Nova")], () => []));
  render(<TodaySpend store={store} open={noopOpen()} openUsage={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", {
      name: "Estimated agent spend today: $0.00",
    }),
  );
  expect(screen.queryByRole("list", { name: "By agent" })).toBeNull();
  expect(screen.getByText("Estimated at list prices")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open Usage" })).toBeTruthy();
});

it("shows nothing without an agent on this computer", async () => {
  const usage = vi.fn(() => [session("s", 1)]);
  const store = todayStore(host([], usage));
  const { container } = render(
    <TodaySpend store={store} open={noopOpen()} openUsage={vi.fn()} />,
  );
  await store.refresh();
  expect(container.textContent).toBe("");
});
