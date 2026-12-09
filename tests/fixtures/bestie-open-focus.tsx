// Go to Plugins into the real Bestie DM through the app's own navigation: the
// shell binds each page request after the page renders, and the Bestie page
// can read its saved choice later still. Real Plugins rows and keys, in a
// minimal shell with #main-content. Options: ?bestie starts on the DM,
// ?account shows the registered Bestie page, which reads the saved choice
// until bestieFixture.finishReadingBestie(), ?collapsible gives the sidebar the
// shell's Hide sidebar control and its collapsing track, transition included.
// bestieFixture.switchCommunity() selects another community; the sidebar is
// keyed by community, as the app's is, so its Plugins list is rendered anew.
import { StrictMode, useRef, useState, useSyncExternalStore } from "react";
import { apply as applyBestie } from "../../src/bundled/bestie";
import { Context } from "@deepseek-ai/cordis";
import { createShortcutBindings } from "../../src/features/shortcuts/preferences";
import { ShortcutsService } from "../../src/features/shortcuts/service";
import { PageNavigation as PageRows } from "../../src/app/shell/PageNavigation";
import {
  PLUGIN_KEYS_HINT,
  PLUGIN_KEYS_HINT_ID,
  usePluginKeys,
} from "../../src/app/shell/PluginKeys";
import { BESTIE_PAGE } from "../../src/app/shell/bestie-context";
import type { RegisteredPage } from "../../src/features/pages/service";
import type { Communities } from "../../src/features/communities/service";
import { createRoot } from "react-dom/client";
import { ForwardMessageProvider } from "../../src/features/messages/ForwardMessage";
import {
  BestieConversation,
  useVisitFocus,
} from "../../src/bundled/bestie/BestieConversation";
import { useAppNavigation } from "../../src/app/navigation";
import type { AppServices } from "../../src/app/services";
import { provideNavigation } from "../../src/features/navigation/service";
import { createRelaySession } from "../../src/features/relay/session";
import type { RelayData } from "../../src/features/relay/service";
import {
  keypair,
  message,
  metadata,
  roster,
  summary,
  bounds,
  signed,
  profile,
  threadWindowPage,
} from "../../src/features/relay/testing";
import { ToastProvider } from "../../src/shared/design-system/ui/Toast";
import { RobotIcon } from "../../src/shared/design-system/icons";
import "../../src/shared/styles/globals.css";

const viewer = keypair(),
  agent = keypair(),
  authority = keypair();
const id = "11111111-1111-4111-8111-111111111111";
const scope = `https://test.example:${viewer.pubkey}`;
const search = new URLSearchParams(location.search);
const long = search.has("long");
const roots = [
  "Planning the day",
  "A second conversation",
  "[View profile](https://profile.test/person)",
]
  .concat(long ? ["A fourth planning message"] : [])
  .map((text, index) =>
    message(
      viewer,
      id,
      long
        ? `${text}\n${"More planning details for the day.\n".repeat(8)}`
        : text,
      1700000000 + index,
    ),
  );
const replies = roots.map((root, index) =>
  message(agent, id, `Reply ${index + 1}`, 1700000010 + index, [
    ["e", root.id, "", "reply"],
  ]),
);
// The agent's details message, whose brief holds back the rest.
const findings = search.has("details")
  ? [
      message(
        agent,
        id,
        `Findings brief\n\n${"More of the findings follow. ".repeat(30)}`,
        1700000020,
        [["audience", "details"]],
      ),
    ]
  : [];
let finishReadingBestie: (agent: string) => void = () => {};
const accountChoice = new Promise<string>(
  (resolve) => (finishReadingBestie = resolve),
);
const agentsOnDevice = {
  status: "ready" as const,
  agents: [
    {
      pubkey: agent.pubkey,
      name: "Bestie",
      relayUrl: "wss://test.example",
      owner: viewer.pubkey,
    },
  ],
};
const owner = createRelaySession(
  {
    viewer: viewer.pubkey,
    relayAuthor: authority.pubkey,
    scope: "https://test.example",
    media: () => undefined,
    readMainAgent: async () => accountChoice,
    writeMainAgent: async () => {},
    openDirectMessage: async () => {
      throw new Error("This fixture only exercises opening the forward dialog");
    },
    writer: {
      kinds: [9, 9000],
      sign: async (event) => signed(viewer, event),
      publish: async () => {},
    },
    query: async (filters) =>
      (
        await Promise.all(
          filters.map(async (filter) => {
            if (filter.thread_window)
              return threadWindowPage(
                {
                  relay: authority,
                  scope: "https://test.example",
                  viewer: viewer.pubkey,
                },
                filter,
                [...roots, ...replies],
              );
            if (filter.kinds?.includes(0))
              return [
                profile(viewer, { name: "Avery" }),
                profile(agent, { name: "Bestie" }),
              ];
            if (filter.kinds?.includes(39000))
              return [
                metadata(authority, id, "Bestie DM", 1700000000, [
                  ["channel_type", "dm"],
                  ["t", "dm"],
                ]),
              ];
            if (filter.kinds?.includes(39002))
              return [roster(authority, id, [viewer.pubkey, agent.pubkey])];
            if (filter.top_level)
              return [
                ...roots,
                ...findings,
                ...roots.map((root) =>
                  summary(authority, id, root.id, {
                    reply_count: 1,
                    participants: [agent.pubkey],
                  }),
                ),
                bounds(authority, id, "head", {
                  has_more: false,
                  next_cursor: null,
                }),
              ];
            if (filter.kinds && !filter.kinds.includes(9)) return [];
            return roots.flatMap((root, index) =>
              filter.ids?.includes(root.id) || filter["#e"]?.includes(root.id)
                ? [root, ...replies.slice(index, index + 1)]
                : [],
            );
          }),
        )
      ).flat(),
  },
  {
    outboxStorage: { load: () => [], save() {} },
    agentChoices: {
      snapshot: () => agentsOnDevice,
      subscribe: () => () => {},
      refresh: async () => {},
    },
  },
);
await new Promise<void>((resolve) => {
  const unsubscribe = owner.session.channels.subscribeList(() => {
    if (owner.session.channels.list().status === "ready") {
      unsubscribe();
      resolve();
    }
  });
  owner.session.channels.ensureList();
});
const channel = owner.session.channels
  .list()
  .channels.find((channel) => channel.id === id);
if (!channel) throw new Error("Missing fixture DM");
const verifiedChannel = channel;
const appNavigationHost = provideNavigation(
  new Context(),
  null as unknown as Window,
);
const initialTarget = {
  version: 1,
  kind: "page",
  pluginId: search.has("bestie") ? "buzz.bestie" : "example.notes",
  pageId: search.has("bestie") ? "bestie" : "notes",
} as const;
const navigator = appNavigationHost.navigation;
void navigator.open(initialTarget);
const snapshot = {
  status: "ready" as const,
  generation: 1,
  scope,
  viewer: viewer.pubkey,
  session: owner.session,
};
const relay = {
  snapshot: () => snapshot,
  subscribe: () => () => {},
} as unknown as RelayData;
const empty: readonly never[] = [];
const contribution = { snapshot: () => empty, subscribe: () => () => {} };
function ProfileContent() {
  const [note, setNote] = useState("");
  return (
    <>
      <p>Fixture profile</p>
      <label>
        Profile note
        <input value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
    </>
  );
}
const profilePanel = {
  id: "profile",
  key: "buzz.profiles/profile",
  pluginId: "buzz.profiles",
  revision: "fixture",
  title: "Profile",
  // Stays until closed, so it can be moved to the main pane.
  keepOpen: true,
  matches: (target: string) => target.startsWith("https://profile.test/"),
  component: ProfileContent,
};
const availablePanels = [profilePanel];
const panels = {
  snapshot: () => availablePanels,
  subscribe: contribution.subscribe,
  resolve: (target: string) =>
    profilePanel.matches(target) ? profilePanel : undefined,
};
const shortcutCtx = new Context();
shortcutCtx.provide("pluginStatus", {
  isActive: () => true,
  subscribe: () => () => {},
});
const bindings = createShortcutBindings(window);
const shortcuts = new ShortcutsService(shortcutCtx, window, bindings);
let client = { viewer: viewer.pubkey, selected: "community" };
const communityListeners = new Set<() => void>();
const communities = {
  subscribe: (listener: () => void) => {
    communityListeners.add(listener);
    return () => communityListeners.delete(listener);
  },
  snapshot: () => client,
  relay: { subscribe: () => () => {}, snapshot: () => snapshot },
} as unknown as Communities;
const page = (key: string, title: string): RegisteredPage => {
  const [pluginId, id] = key.split("/") as [string, string];
  return {
    key,
    pluginId,
    id,
    title,
    revision: "1",
    route: { version: 1, validate: () => true },
    primary: true,
    component: () => null,
  };
};
const pages = [
  page(BESTIE_PAGE, "Bestie"),
  page("example.notes/notes", "Notes"),
];
const targetFor = (key: string) => {
  const [pluginId, pageId] = key.split("/") as [string, string];
  return { version: 1, kind: "page", pluginId, pageId } as const;
};
Object.assign(window, {
  bestieFixture: {
    back: navigator.back,
    forward: navigator.forward,
    target: () => navigator.snapshot().entry.target,
    open: navigator.open,
    refuseNextBestieOpen() {
      window.bestieFixture.refusals = 0;
      const release = appNavigationHost.guardDeparture((target, decide) => {
        if (target.kind !== "page" || target.pluginId !== "buzz.bestie")
          return false;
        window.bestieFixture.refusals += 1;
        decide(false);
        release();
        return true;
      });
    },
    channelId: id,
    switchCommunity() {
      client = { ...client, selected: "other community" };
      for (const listener of communityListeners) listener();
    },
    attempt: () => navigator.snapshot().attempt.id,
    rootIds: roots.map((root) => root.id),
  },
});
const pluginState = {
  configuration: { status: "ready", catalog: { plugins: [] } },
  activation: {},
};
const navigationServices = {
  navigation: appNavigationHost.navigation,
  navigationHost: appNavigationHost,
  communities,
  pages: { snapshot: () => pages, subscribe: contribution.subscribe },
  plugins: { snapshot: () => pluginState, subscribe: contribution.subscribe },
  settingsCards: { subscribe: contribution.subscribe },
  relay,
} as unknown as AppServices;
let BestiePage: RegisteredPage["component"] = () => null;
applyBestie({
  agents: { registerTab() {} },
  relay,
  panels,
  navigation: navigator,
  conversation: { tools: contribution, inline: contribution },
  settingsCards: {},
  effect() {},
  pages: {
    register(page: RegisteredPage) {
      BestiePage = page.component;
    },
  },
} as never);
Object.assign(window.bestieFixture, {
  finishReadingBestie: () => finishReadingBestie(agent.pubkey),
});
function Shell() {
  const [searchShown, setSearchShown] = useState(true);
  const collapsible = search.has("collapsible");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const shown = useRef(sidebarOpen);
  shown.current = sidebarOpen;
  Object.assign(window.bestieFixture, {
    dismissSidebarSearch: () => setSearchShown(false),
  });
  const { entry } = useSyncExternalStore(
    navigator.subscribe,
    navigator.snapshot,
  );
  const { selected: community } = useSyncExternalStore(
    communities.subscribe,
    communities.snapshot,
  );
  const selected =
    entry.target.kind === "page"
      ? `${entry.target.pluginId}/${entry.target.pageId}`
      : "";
  const pluginKeys = usePluginKeys({
    shortcuts,
    communities,
    pages,
    desktop: true,
    // As the shell's: show the sidebar, and put it back as it was.
    reveal: collapsible
      ? () => {
          const before = shown.current;
          setSidebarOpen(true);
          return () => setSidebarOpen(before);
        }
      : undefined,
  });
  const route = useAppNavigation(navigationServices);
  const presentation = useSyncExternalStore(
    route.presented.subscribe,
    route.presented.get,
  );
  const pageNavigation = route.workspaceRequestFor(presentation);
  const visitFocus = useVisitFocus(pageNavigation);
  return (
    <ToastProvider>
      <div
        style={{
          display: "flex",
          height: "100%",
          color: "var(--text-standard)",
        }}
      >
        <div
          id="shell-navigation"
          className="shell-navigation"
          data-sidebar-collapsible={collapsible || undefined}
          data-sidebar-open={sidebarOpen || undefined}
          aria-hidden={!sidebarOpen}
          inert={!sidebarOpen}
        >
          <div className="shell-navigation-content">
            <aside
              key={community}
              aria-label="Sidebar"
              style={{ width: 220, padding: 8 }}
            >
              {searchShown && <input aria-label="Sidebar search" />}
              <nav
                aria-label="Pages"
                className="shell-pages"
                data-plugin-list=""
              >
                <PageRows
                  pages={pages}
                  selected={selected}
                  onSelect={(key) => void navigator.open(targetFor(key))}
                  pluginKeys={pluginKeys}
                />
                {pluginKeys.active && (
                  <span id={PLUGIN_KEYS_HINT_ID} hidden>
                    {PLUGIN_KEYS_HINT}
                  </span>
                )}
              </nav>
            </aside>
          </div>
        </div>
        <main
          id="main-content"
          tabIndex={-1}
          style={{ flex: 1, overflow: "hidden" }}
        >
          {collapsible && (
            <button type="button" onClick={() => setSidebarOpen((o) => !o)}>
              {sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            </button>
          )}
          {selected === BESTIE_PAGE && search.has("account") ? (
            <BestiePage navigation={pageNavigation} />
          ) : selected === BESTIE_PAGE ? (
            <BestieConversation
              session={owner.session}
              scope={scope}
              channel={verifiedChannel}
              agent={{ pubkey: agent.pubkey, name: "Bestie" }}
              icon={<RobotIcon size="1rem" />}
              host={{ relay, panels, navigation: navigator }}
              extensions={{ tools: contribution, inline: contribution }}
              navigator={navigator}
              navigation={pageNavigation}
              visitFocus={visitFocus}
            />
          ) : (
            <section aria-label="Notes">
              <h1>Notes</h1>
              <input aria-label="Note" />
            </section>
          )}
        </main>
      </div>
      <ForwardMessageProvider
        session={owner.session}
        scope={scope}
        navigation={navigator}
        renderDialog
      >
        {null}
      </ForwardMessageProvider>
    </ToastProvider>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
createRoot(root).render(
  <StrictMode>
    <Shell />
  </StrictMode>,
);
