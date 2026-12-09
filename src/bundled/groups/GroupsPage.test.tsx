// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import type { PageNavigation } from "../../features/navigation/service";
import { eventDto, type RelayEvent } from "../../features/relay/events";
import { inviteGroupAgent } from "../../features/group-agents/community";
import { enrollGroupAgent } from "../builderlab/agents/group-enrollment";
import { createAgentClient } from "../builderlab/agents/client";
import type { Builderlab } from "../builderlab/service";
import { createTestSession, deferred } from "../builderlab/test-helpers";
import { matchesEvent } from "../../features/relay/projection";
import type { RelayData } from "../../features/relay/service";
import { createRelaySession } from "../../features/relay/session";
import { keypair, profile, signed } from "../../features/relay/testing";
import { ToastProvider } from "../../shared/design-system/ui/Toast";
import { addPeople, GroupsPage, groupRoute, isGroupsRoute } from "./GroupsPage";
import type { RelaySession } from "../../features/relay/session";

const relay = keypair();
const avery = keypair();
const taylor = keypair();
const jordan = keypair();
const priya = keypair();
// An agent key a group owns: no owner attestation, only the relay's receipt.
const helper = keypair();
const release = "22222222-2222-4222-8222-222222222222";
const design = "33333333-3333-4333-8333-333333333333";
const ops = "44444444-4444-4444-8444-444444444444";
const destination = "77777777-7777-4777-8777-777777777777";
const registration = "55555555-5555-4555-8555-555555555555";
const stops: (() => void)[] = [];
// Events a test adds to the relay after the page first reads.
const later: RelayEvent[] = [];
// What the relay stores for each write the page publishes.
let relayed: (event: RelayEvent) => RelayEvent[] = () => [];
const published: RelayEvent[] = [];

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom has no top layer; browser tests own popup paint and hit testing.
  HTMLElement.prototype.showPopover = function () {
    this.style.display = "block";
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  for (const stop of stops.splice(0)) stop();
  later.length = 0;
  published.length = 0;
  relayed = () => [];
});

// The relay's own group events: open, admin_adds, typed `group` first.
function group(
  id: string,
  name: string,
  owner: string,
  members: readonly string[],
  created: number,
): RelayEvent[] {
  return [
    signed(relay, {
      kind: 39000,
      content: "",
      tags: [
        ["d", id],
        ["name", name],
        ["about", `About ${name}`],
        ["public"],
        // Admin-only adds, as the relay states them.
        ["restricted"],
        ["admin_adds"],
        ["closed"],
        ["t", "group"],
        ["P", owner],
        ["created_at", String(created)],
      ],
    }),
    ...roster(id, owner, [
      [owner, "owner"],
      ...members.map((member) => [member, "member"] as const),
    ]),
  ];
}

/** A group's roles and roster as the relay states them, at `at`. */
function roster(
  id: string,
  creator: string,
  roles: readonly (readonly [string, string])[],
  at?: number,
): RelayEvent[] {
  const tags = [
    ["d", id],
    ["t", "group"],
    ["P", creator],
  ];
  const time = at ? { created_at: at } : {};
  return [
    signed(relay, {
      kind: 39001,
      content: "",
      ...time,
      tags: [
        ...tags,
        ...roles
          .filter(([, role]) => role === "owner" || role === "admin")
          .map(([key, role]) => ["p", key, role]),
      ],
    }),
    signed(relay, {
      kind: 39002,
      content: "",
      ...time,
      tags: [...tags, ...roles.map(([key, role]) => ["p", key, "", role])],
    }),
  ];
}

/** A group's metadata after a rename: the same but for its name. */
function renamed(id: string, name: string) {
  const metadata = events.find(
    (event) =>
      event.kind === 39000 && event.tags.some(([, value]) => value === id),
  );
  return signed(relay, {
    kind: 39000,
    content: "",
    created_at: 1_700_000_100,
    tags: (metadata?.tags ?? []).map((tag) =>
      tag[0] === "name" ? ["name", name] : tag,
    ),
  });
}

/** The relay keeps only the newest of each group record. */
function current(stored: readonly RelayEvent[]) {
  const newest = new Map<string, RelayEvent>();
  for (const event of stored) {
    if (event.kind < 39000 || event.kind > 39002) continue;
    const key = `${event.kind}:${event.tags.find(([name]) => name === "d")?.[1]}`;
    const held = newest.get(key);
    if (!held || held.created_at < event.created_at) newest.set(key, event);
  }
  return stored.filter(
    (event) =>
      event.kind < 39000 ||
      event.kind > 39002 ||
      [...newest.values()].includes(event),
  );
}

const events = [
  ...group(
    release,
    "Release captains",
    taylor.pubkey,
    [avery.pubkey, jordan.pubkey],
    100,
  ),
  ...group(design, "Design reviews", avery.pubkey, [priya.pubkey], 200),
  ...group(ops, "Ops", taylor.pubkey, [jordan.pubkey, priya.pubkey], 300),
  profile(avery, { name: "Avery Kim" }),
  profile(taylor, { name: "Taylor Brooks" }),
  profile(jordan, { name: "Jordan Park" }),
  profile(priya, { name: "Priya Raman" }),
];

function receipt(groupId: string, state = "active") {
  return signed(relay, {
    kind: 39011,
    content: "",
    tags: [
      ["d", helper.pubkey],
      ["p", helper.pubkey],
      ["owner", "group"],
      ["a", `39000:${relay.pubkey}:${groupId}`],
      ["state", state],
      ["binding", "66666666-6666-4666-8666-666666666666"],
      ["rev", "1"],
    ],
  });
}

const writer = {
  sign: async (template: Parameters<typeof signed>[1]) =>
    signed(avery, template),
  publish: async (event: RelayEvent) => {
    published.push(event);
    later.push(...relayed(event));
  },
};

function setup(
  route?: string,
  {
    groups = true,
    shared = false,
    canSignShared = shared,
    createGroupAgent,
    failProfileRead,
  }: {
    groups?: boolean;
    shared?: boolean;
    canSignShared?: boolean;
    createGroupAgent?: Builderlab["createGroupAgent"];
    failProfileRead?: () => boolean;
  } = {},
) {
  const reads: Record<string, unknown>[] = [];
  const owner = createRelaySession(
    {
      viewer: avery.pubkey,
      relayAuthor: relay.pubkey,
      ...(shared ? { archiveAuthority: relay.pubkey } : {}),
      ...(canSignShared
        ? {
            signGroupBinding: async (template: Parameters<typeof signed>[1]) =>
              eventDto(signed(avery, template)),
          }
        : {}),
      ...(groups ? { groups: true as const } : {}),
      media: () => undefined,
      async query(filters) {
        reads.push(...filters);
        if (
          filters.some(
            ({ kinds, authors }) =>
              kinds?.includes(0) && authors?.includes(helper.pubkey),
          ) &&
          failProfileRead?.()
        )
          throw new Error("Profile read unavailable");
        return current([...events, ...later])
          .filter((event) =>
            filters.some(({ search, ...filter }) =>
              // The people picker's directory search: profiles by name.
              search
                ? event.kind === 0 &&
                  matchesEvent(event, filter) &&
                  event.content.toLowerCase().includes(search.toLowerCase())
                : matchesEvent(event, filter),
            ),
          )
          .map(eventDto);
      },
      ...(shared ? { writer } : {}),
      memberAdministration: writer,
      channelLifecycle: writer,
      channelDetails: writer,
    },
    { outboxStorage: { load: () => [], save() {} } },
  );
  stops.push(owner.dispose);
  const snapshot = Object.freeze({
    status: "ready",
    generation: 1,
    viewer: avery.pubkey,
    scope: "fixture",
    origin: "https://community.example.org",
    session: owner.session,
  });
  const relayData = {
    subscribe: () => () => {},
    snapshot: () => snapshot,
  } as unknown as RelayData;
  const navigator = {
    open: vi.fn(async () => ({ status: "opened" }) as never),
  };
  const page = (route?: string) => {
    const navigation = {
      target: {
        version: 1,
        kind: "page",
        pluginId: "buzz.groups",
        pageId: "groups",
        ...(route ? { route: { version: 1, params: { group: route } } } : {}),
      },
    } as unknown as PageNavigation;
    return (
      <ToastProvider>
        <GroupsPage
          relay={relayData}
          navigator={navigator}
          navigation={navigation}
          createGroupAgent={createGroupAgent}
        />
      </ToastProvider>
    );
  };
  const { rerender } = render(page(route));
  /** Moves the page to a group's route, or the list without one. */
  const show = (to?: string) => rerender(page(to));
  return { navigator, reads, session: owner.session, show };
}

it("lists the viewer's groups apart from the community's other groups", async () => {
  const user = userEvent.setup();
  const { navigator } = setup();
  const yours = (
    await screen.findByRole("heading", { name: "Your groups" })
  ).closest(".buzz-content-header")?.parentElement as HTMLElement;
  expect(
    await within(yours).findByRole("button", { name: /Release captains/ }),
  ).toHaveTextContent("3 people");
  expect(
    within(yours).getByRole("button", { name: /Design reviews/ }),
  ).toHaveTextContent("2 people");
  const others = screen
    .getByRole("heading", { name: "Other groups" })
    .closest(".buzz-content-header")?.parentElement as HTMLElement;
  // Anyone may see who is in a group, so its count is right for outsiders.
  expect(within(others).getByRole("button", { name: /Ops/ })).toHaveTextContent(
    "3 people",
  );
  expect(
    within(others).queryByRole("button", { name: /Release captains/ }),
  ).toBeNull();
  await user.click(screen.getByRole("button", { name: /Release captains/ }));
  expect(navigator.open).toHaveBeenCalledWith({
    version: 1,
    kind: "page",
    pluginId: "buzz.groups",
    pageId: "groups",
    route: { version: 1, params: { group: release } },
  });
});

it("lets a group's owner add and manage people", async () => {
  const user = userEvent.setup();
  setup(design);
  expect(
    await screen.findByRole("heading", { name: "Design reviews" }),
  ).toBeVisible();
  expect(await screen.findByText("Priya Raman")).toBeVisible();
  expect(screen.getByRole("button", { name: /Add people/ })).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Options for Priya Raman" }),
  );
  expect(
    await screen.findByRole("menuitem", { name: "Make owner" }),
  ).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Make admin" })).toBeVisible();
  expect(
    screen.getByRole("menuitem", { name: "Remove from group" }),
  ).toBeVisible();
});

it("asks before removing someone, and removes them once confirmed", async () => {
  const user = userEvent.setup();
  setup(design);
  relayed = (event) =>
    event.kind === 9001
      ? roster(design, avery.pubkey, [[avery.pubkey, "owner"]], 1_700_000_100)
      : [];
  await user.click(
    await screen.findByRole("button", { name: "Options for Priya Raman" }),
  );
  await user.click(
    await screen.findByRole("menuitem", { name: "Remove from group" }),
  );
  const dialog = await screen.findByRole("alertdialog", {
    name: "Remove Priya Raman from Design reviews?",
  });
  expect(dialog).toHaveTextContent("Priya Raman stays in any chat channels.");
  // Cancel sends nothing.
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(published).toEqual([]);
  await user.click(
    screen.getByRole("button", { name: "Options for Priya Raman" }),
  );
  await user.click(
    await screen.findByRole("menuitem", { name: "Remove from group" }),
  );
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Remove",
    }),
  );
  await vi.waitFor(() => expect(screen.queryByText("Priya Raman")).toBeNull());
  expect(published.map(({ kind, tags }) => ({ kind, tags }))).toEqual([
    {
      kind: 9001,
      tags: [
        ["h", design],
        ["p", priya.pubkey],
      ],
    },
  ]);
});

it("has an only owner make someone else owner before leaving", async () => {
  const user = userEvent.setup();
  const { navigator } = setup(design);
  relayed = (event) =>
    event.kind === 9000
      ? roster(
          design,
          avery.pubkey,
          [
            [avery.pubkey, "owner"],
            [priya.pubkey, "owner"],
          ],
          1_700_000_100,
        )
      : event.kind === 9022
        ? roster(design, avery.pubkey, [[priya.pubkey, "owner"]], 1_700_000_200)
        : [];
  await screen.findByText("Priya Raman");
  await user.click(screen.getByRole("button", { name: "Group options" }));
  await user.click(
    await screen.findByRole("menuitem", { name: "Leave group" }),
  );
  const blocked = await screen.findByRole("alertdialog", {
    name: "Make someone else owner first",
  });
  expect(blocked).toHaveTextContent(
    "You're the only owner of Design reviews. Make another member owner, then you can leave.",
  );
  await user.click(within(blocked).getByRole("button", { name: "Got it" }));
  expect(published).toEqual([]);
  // Making Priya an owner keeps the viewer one too.
  await user.click(
    screen.getByRole("button", { name: "Options for Priya Raman" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Make owner" }));
  await vi.waitFor(() => expect(screen.getAllByText("Owner")).toHaveLength(2));
  expect(published.at(-1)?.tags).toEqual([
    ["h", design],
    ["p", priya.pubkey],
    ["role", "owner"],
  ]);
  await user.click(screen.getByRole("button", { name: "Group options" }));
  await user.click(
    await screen.findByRole("menuitem", { name: "Leave group" }),
  );
  const leave = await screen.findByRole("alertdialog", {
    name: "Leave Design reviews?",
  });
  await user.click(within(leave).getByRole("button", { name: "Leave group" }));
  await vi.waitFor(() =>
    expect(navigator.open).toHaveBeenCalledWith(
      expect.not.objectContaining({ route: expect.anything() }),
    ),
  );
  expect(published.at(-1)).toMatchObject({ kind: 9022, tags: [["h", design]] });
});

it("lets an owner rename a group, keeps its description, and checks an unconfirmed rename", async () => {
  const user = userEvent.setup();
  setup(design);
  // The relay takes the rename, but the first readback doesn't show it.
  await screen.findByText("Priya Raman");
  await user.click(screen.getByRole("button", { name: "Group options" }));
  await user.click(
    await screen.findByRole("menuitem", { name: "Rename group" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Rename group" });
  const field = within(dialog).getByRole("textbox", { name: "Name" });
  await user.clear(field);
  await user.type(field, "Design crit");
  await user.click(within(dialog).getByRole("button", { name: "Save" }));
  // Checking reads it back, never sending it again.
  const check = await within(dialog).findByRole("button", {
    name: "Check rename",
  });
  expect(within(dialog).getByRole("status")).toHaveTextContent(
    "The rename may have been saved.",
  );
  later.push(renamed(design, "Design crit"));
  await user.click(check);
  expect(
    await screen.findByRole("heading", { name: "Design crit" }),
  ).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "Rename group" })).toBeNull();
  expect(published.filter(({ kind }) => kind === 9002)).toHaveLength(1);
  expect(published.at(-1)).toMatchObject({
    kind: 9002,
    tags: [
      ["h", design],
      ["name", "Design crit"],
      ["about", "About Design reviews"],
    ],
  });
});

it("shows another person's rename and removal when the group opens again", async () => {
  const { show } = setup(design);
  expect(await screen.findByText("Priya Raman")).toBeVisible();
  // Meanwhile someone else renamed the group and removed Priya.
  later.push(
    renamed(design, "Design crit"),
    ...roster(design, avery.pubkey, [[avery.pubkey, "owner"]], 1_700_000_100),
  );
  show();
  expect(
    await screen.findByRole("button", { name: /Design crit/ }),
  ).toHaveTextContent("1 person");
  show(design);
  expect(
    await screen.findByRole("heading", { name: "Design crit" }),
  ).toBeVisible();
  await vi.waitFor(() => expect(screen.queryByText("Priya Raman")).toBeNull());
});

it("shows a member the group's people read-only", async () => {
  setup(release);
  expect(
    await screen.findByRole("heading", { name: "Release captains" }),
  ).toBeVisible();
  expect(await screen.findByText("Taylor Brooks")).toBeVisible();
  expect(screen.getByText("Jordan Park")).toBeVisible();
  expect(screen.getByText("Owner")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Add people/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Options for/ })).toBeNull();
  expect(screen.queryByText("Want to join?")).toBeNull();
  // A member may only leave.
  await userEvent.click(screen.getByRole("button", { name: "Group options" }));
  expect(
    await screen.findByRole("menuitem", { name: "Leave group" }),
  ).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "Rename group" })).toBeNull();
});

it("reads a group from the page's route", () => {
  const target = (params: unknown) =>
    ({
      target: {
        version: 1,
        kind: "page",
        pluginId: "buzz.groups",
        pageId: "groups",
        route: { version: 1, params },
      },
    }) as unknown as PageNavigation;
  expect(groupRoute(target({ group: release }))).toBe(release);
  expect(groupRoute(target({ group: "" }))).toBeUndefined();
  expect(groupRoute(target(["x"]))).toBeUndefined();
  expect(groupRoute(undefined)).toBeUndefined();
  expect(isGroupsRoute({})).toBe(true);
  expect(isGroupsRoute({ group: release })).toBe(true);
  expect(isGroupsRoute({ group: release, extra: "x" })).toBe(false);
  expect(isGroupsRoute(["x"])).toBe(false);
});

it("shows a group route as unavailable on a relay without groups", async () => {
  setup(release, { groups: false });
  await vi.waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "Group unavailable" }),
    ).toBeVisible(),
  );
  expect(
    screen.getByText("Groups aren't available in this community."),
  ).toBeVisible();
  expect(screen.queryByText(/^Members/)).toBeNull();
  // Nothing to retry, and nowhere to add a group.
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  cleanup();
  setup(undefined, { groups: false });
  expect(
    await screen.findByRole("heading", { name: "Groups couldn't load" }),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.queryByRole("button", { name: /New group/ })).toBeNull();
});

it("opens a direct link to a group the viewer isn't in by its exact id", async () => {
  const { reads } = setup(ops);
  expect(await screen.findByRole("heading", { name: "Ops" })).toBeVisible();
  // Members load once the group is known.
  expect(await screen.findByText("Priya Raman")).toBeVisible();
  expect(screen.getByText("Jordan Park")).toBeVisible();
  // Someone outside it learns whom to ask.
  expect(
    screen.getByText(
      "Ask Taylor Brooks. Owners and admins add people to this group.",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Group options" })).toBeNull();
  await userEvent.type(
    screen.getByRole("searchbox", { name: "Search members" }),
    "jor",
  );
  expect(screen.getByText("Jordan Park")).toBeVisible();
  expect(screen.queryByText("Priya Raman")).toBeNull();
  const lookups = reads.filter(
    (filter) =>
      (filter.kinds as number[] | undefined)?.includes(39000) &&
      (filter["#t"] as string[] | undefined)?.includes("group"),
  );
  expect(lookups.length).toBeGreaterThan(0);
  for (const lookup of lookups) expect(lookup["#d"]).toEqual([ops]);
});

it("keeps the members shown and clears added people when an add is unconfirmed", async () => {
  const user = userEvent.setup();
  setup(design);
  await user.click(await screen.findByRole("button", { name: /Add people/ }));
  const dialog = await screen.findByRole("dialog", { name: "Add people" });
  // The picker names its field as the dialog does, not as a message's.
  expect(within(dialog).queryByText("To:")).toBeNull();
  const picker = within(dialog).getByRole("combobox", { name: "People" });
  await user.type(picker, "Jordan");
  await user.click(await chooseable("Jordan Park"));
  // The relay accepts the add, but the readback never shows it.
  await user.click(within(dialog).getByRole("button", { name: "Add" }));
  expect(
    await within(dialog).findByText(/Some additions are unconfirmed/),
  ).toBeVisible();
  // Jordan went out already: trying again must not send them twice.
  expect(within(dialog).getByRole("button", { name: "Add" })).toBeDisabled();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.getByText("Priya Raman")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(/may have taken effect/);
});

it("shows the verified owning group without adding the agent to the people roster", async () => {
  later.push(receipt(design), profile(helper, { name: "Helper Bot" }));
  setup(design, {
    shared: true,
    canSignShared: false,
    createGroupAgent: enroll(() => ({})),
  });
  expect(await screen.findByText("Helper Bot")).toBeVisible();
  expect(screen.getByText("Owned by Design reviews")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Invite Helper Bot to a channel" }),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "New shared agent" })).toBeNull();
  expect(
    await screen.findByRole("heading", { name: "Members · 2" }),
  ).toBeVisible();
  expect(published).toEqual([]);
});

const bindingTemplate = {
  kind: 24246,
  content: "",
  tags: [
    ["op", "bind"],
    ["p", helper.pubkey],
    ["a", `39000:${relay.pubkey}:${design}`],
    ["u", "https://community.example.org/agent-bindings"],
    ["ref", registration],
  ],
};

function enroll(
  reply: (attempt: number) => Record<string, unknown>,
): NonNullable<Builderlab["createGroupAgent"]> {
  let attempts = 0;
  return (input) =>
    enrollGroupAgent(
      input,
      () => ({ key: registration, storageKey: registration }),
      async (method, body) => {
        if (method === "register-agent") {
          expect(body).toMatchObject({
            agent_name: "Helper Bot",
            owner_group: {
              community: "community.example.org",
              group_id: design,
            },
            idempotency_key: registration,
          });
          return {
            status: "REGISTER_AGENT_STATUS_UNATTESTED",
            agent_id: registration,
            agent_pubkey: helper.pubkey,
          };
        }
        const proof = eventDto(JSON.parse(String(body.binding_request_json)));
        expect(proof).toMatchObject({
          ...bindingTemplate,
          pubkey: avery.pubkey,
        });
        expect(body.agent_pubkey).toBe(helper.pubkey);
        return reply(++attempts);
      },
    );
}

async function startSharedAgent(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", { name: "New shared agent" }),
  );
  const dialog = screen.getByRole("dialog", { name: "New shared agent" });
  await user.type(
    within(dialog).getByRole("textbox", { name: "Name" }),
    "Helper Bot",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Create agent" }),
  );
  return dialog;
}

it("lets the user cancel shared setup while waiting for sign-in", async () => {
  const user = userEvent.setup();
  const started = deferred<AbortSignal>();
  setup(design, {
    shared: true,
    createGroupAgent({ signal }) {
      started.resolve(signal);
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
    },
  });
  const dialog = await startSharedAgent(user);
  const signal = await started.promise;
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog", { name: "New shared agent" })).toBeNull();
  expect(signal.aborted).toBe(true);
});

it.each([17, "ATTEST_AGENT_STATUS_BOUND_PENDING_ACTIVATION"])(
  "shows bound setup with status %s as pending and discovers the agent after retry",
  async (pendingStatus) => {
    const user = userEvent.setup();
    const binding = receipt(design);
    setup(design, {
      shared: true,
      createGroupAgent: enroll((attempt) => {
        if (attempt === 1) later.push(binding);
        else later.push(profile(helper, { name: "Helper Bot" }));
        return {
          status: attempt === 1 ? pendingStatus : "ATTEST_AGENT_STATUS_ACTIVE",
          binding_receipt_json: JSON.stringify(binding),
        };
      }),
    });
    const dialog = await startSharedAgent(user);
    expect(await within(dialog).findByRole("status")).toHaveTextContent(
      /still activating/,
    );
    expect(
      screen.queryByRole("button", { name: /Invite Helper Bot/ }),
    ).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(
      screen.getByRole("button", { name: "Resume agent setup" }),
    );
    const resumed = screen.getByRole("dialog", { name: "New shared agent" });
    const name = within(resumed).getByRole("textbox", { name: "Name" });
    expect(name).toHaveValue("Helper Bot");
    expect(name).toBeDisabled();
    expect(within(resumed).getByRole("status")).toHaveTextContent(
      /still activating/,
    );
    await user.click(
      within(resumed).getByRole("button", { name: "Retry setup" }),
    );
    expect(
      await screen.findByRole("button", {
        name: "Invite Helper Bot to a channel",
      }),
    ).toBeVisible();
    expect(screen.getByText("Owned by Design reviews")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "New shared agent" }),
    ).toBeVisible();
  },
);

const registrationRefused = {
  endpoint: "/register-agent",
  httpStatus: 200,
  response: { status: 7 },
  error: /current group role/,
};

it.each([
  {
    scenario: "a definitive first refusal",
    failures: [registrationRefused],
    distinctKeys: 2,
  },
  {
    scenario: "a refused replay after an uncertain registration",
    failures: [
      {
        endpoint: "/register-agent",
        httpStatus: 503,
        response: {},
        error: /HTTP 503/,
      },
      registrationRefused,
    ],
    distinctKeys: 1,
  },
  {
    scenario: "a refused attestation",
    failures: [
      {
        endpoint: "/attest-agent",
        httpStatus: 200,
        response: { status: 12 },
        error: /refused to activate/,
      },
    ],
    distinctKeys: 1,
  },
])(
  "signs in on create and handles retry after $scenario",
  async ({ failures, distinctKeys }) => {
    vi.stubEnv("VITE_BUZZ_BUILDERLAB_URL", "https://builderlab.example");
    const user = userEvent.setup();
    const keys: string[] = [];
    const binding = receipt(design);
    const remainingFailures = [...failures];
    const provider = createTestSession(
      async () => ({
        revision: "session",
        account: {
          subject: "shared-agent-registrar",
          email: "registrar@example.org",
          canUseRemoteAgents: true,
          canUseBuilderlabDecisions: false,
          canUseHostedTranscription: false,
        },
      }),
      undefined,
      {
        async request({ url, body }) {
          const registering = url.endsWith("/register-agent");
          if (registering) keys.push(JSON.parse(String(body)).idempotency_key);
          const failure = remainingFailures[0];
          if (failure && url.endsWith(failure.endpoint)) {
            remainingFailures.shift();
            return {
              status: failure.httpStatus,
              headers: {},
              body: JSON.stringify(failure.response),
            };
          }
          if (registering)
            return {
              status: 200,
              headers: {},
              body: JSON.stringify({
                status: 1,
                agent_id: registration,
                agent_pubkey: helper.pubkey,
              }),
            };
          expect(url).toMatch(/\/attest-agent$/);
          later.push(binding, profile(helper, { name: "Helper Bot" }));
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              status: 1,
              binding_receipt_json: JSON.stringify(binding),
            }),
          };
        },
      },
    );
    stops.push(provider.dispose);
    setup(design, {
      shared: true,
      createGroupAgent: createAgentClient(provider, null).createGroupAgent,
    });
    const dialog = await startSharedAgent(user);
    for (const { error } of failures) {
      expect(await within(dialog).findByRole("alert")).toHaveTextContent(error);
      await user.click(
        within(dialog).getByRole("button", { name: "Create agent" }),
      );
    }
    expect(
      await screen.findByRole("button", {
        name: "Invite Helper Bot to a channel",
      }),
    ).toBeVisible();
    expect(keys).toHaveLength(failures.length + 1);
    expect(new Set(keys).size).toBe(distinctKeys);
  },
);

it("reloads an evicted shared agent profile while its group is open", async () => {
  later.push(receipt(design), profile(helper, { name: "Helper Bot" }));
  const { session, reads } = setup(design, { shared: true });
  const invite = { name: "Invite Helper Bot to a channel" };
  expect(await screen.findByRole("button", invite)).toBeVisible();
  const people = Array.from(
    { length: session.profiles.limit?.() ?? 1024 },
    (_, index) => profile(keypair(), { name: `Person ${index}` }),
  );
  later.push(...people);
  const readCount = () =>
    reads.filter(
      ({ kinds, authors }) =>
        (kinds as number[] | undefined)?.includes(0) &&
        (authors as string[] | undefined)?.includes(helper.pubkey),
    ).length;
  const initialReads = readCount();
  await act(async () => {
    await session.profiles.ensure(people.map(({ pubkey }) => pubkey));
  });
  expect(await screen.findByRole("button", invite)).toBeVisible();
  expect(readCount()).toBeGreaterThan(initialReads);
}, 30_000);

it("can retry a failed shared agent profile read", async () => {
  const user = userEvent.setup();
  let unavailable = true;
  later.push(receipt(design), profile(helper, { name: "Helper Bot" }));
  setup(design, { shared: true, failProfileRead: () => unavailable });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /shared agent profiles couldn't load/i,
  );
  unavailable = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByRole("button", {
      name: "Invite Helper Bot to a channel",
    }),
  ).toBeVisible();
});

it.each([
  ["another group", receipt(ops)],
  ["suspended", receipt(design, "suspended")],
] as const)(
  "refuses an active response carrying a %s receipt",
  async (_case, binding) => {
    const user = userEvent.setup();
    setup(design, {
      shared: true,
      createGroupAgent: enroll(() => ({
        status: "ATTEST_AGENT_STATUS_ACTIVE",
        binding_receipt_json: JSON.stringify(binding),
      })),
    });
    const dialog = await startSharedAgent(user);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /could not be verified/,
    );
    expect(screen.queryByText("Owned by Design reviews")).toBeNull();
  },
);

function destinationRecords(
  role: "owner" | "admin" | "member" | "guest",
  adminAdds = false,
) {
  const owner = role === "owner" ? avery.pubkey : taylor.pubkey;
  const members: [string, string][] = [[owner, "owner"]];
  if (owner !== avery.pubkey) members.push([avery.pubkey, role]);
  return [
    signed(relay, {
      kind: 39000,
      content: "",
      tags: [
        ["d", destination],
        ["t", "stream"],
        ["name", "Project chat"],
        ["public"],
        ...(adminAdds ? [["admin_adds"]] : []),
      ],
    }),
    ...roster(destination, owner, members).map((event) =>
      signed(relay, {
        ...event,
        tags: event.tags.map((tag) => (tag[0] === "t" ? ["t", "stream"] : tag)),
      }),
    ),
  ];
}

it.each(["owner", "admin", "member"] as const)(
  "invites a verified agent to a chat as a group %s",
  async (role) => {
    const since = 1_700_000_100;
    const owner = role === "owner" ? avery.pubkey : taylor.pubkey;
    const members: [string, string][] = [[owner, "owner"]];
    if (owner !== avery.pubkey) members.push([avery.pubkey, role]);
    later.push(
      receipt(design),
      ...roster(design, owner, members, since),
      ...destinationRecords(role),
    );
    const { session } = setup(design, { shared: true });
    session.channels.ensureList();
    await vi.waitFor(() =>
      expect(session.channels.list().channels).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: destination, viewerRole: role }),
        ]),
      ),
    );
    relayed = () =>
      roster(destination, owner, [...members, [helper.pubkey, "bot"]], since);
    await inviteGroupAgent(
      session,
      { relay: relay.pubkey, group: design },
      { pubkey: helper.pubkey, channelId: destination },
      new AbortController().signal,
    );
    expect(published).toEqual([
      expect.objectContaining({
        kind: 9000,
        tags: expect.arrayContaining([
          ["h", destination],
          ["p", helper.pubkey],
        ]),
      }),
    ]);
    expect(
      await screen.findByRole("heading", {
        name: `Members · ${members.length}`,
      }),
    ).toBeVisible();
  },
);

it.each(["group role removed", "channel admins only"] as const)(
  "does not send the invite when %s",
  async (failure) => {
    later.push(
      receipt(design),
      ...destinationRecords("member", failure === "channel admins only"),
    );
    if (failure === "group role removed")
      later.push(
        ...roster(
          design,
          taylor.pubkey,
          [[taylor.pubkey, "owner"]],
          1_700_000_100,
        ),
      );
    const { session } = setup(design, { shared: true });
    session.channels.ensureList();
    await vi.waitFor(() =>
      expect(session.channels.list().channels).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: destination })]),
      ),
    );
    await expect(
      inviteGroupAgent(
        session,
        { relay: relay.pubkey, group: design },
        { pubkey: helper.pubkey, channelId: destination },
        new AbortController().signal,
      ),
    ).rejects.toThrow(
      failure === "group role removed"
        ? /current group role/
        : /cannot add members/,
    );
    expect(published).toEqual([]);
  },
);

it("fails a role change someone else made first instead of reporting it done", async () => {
  const user = userEvent.setup();
  setup(design);
  await user.click(
    await screen.findByRole("button", { name: "Options for Priya Raman" }),
  );
  // Meanwhile another admin made Priya an admin.
  const promoted = Math.floor(Date.now() / 1000) + 60;
  const tags = [
    ["d", design],
    ["t", "group"],
    ["P", avery.pubkey],
  ];
  later.push(
    signed(relay, {
      kind: 39001,
      content: "",
      created_at: promoted,
      tags: [
        ...tags,
        ["p", avery.pubkey, "owner"],
        ["p", priya.pubkey, "admin"],
      ],
    }),
    signed(relay, {
      kind: 39002,
      content: "",
      created_at: promoted,
      tags: [
        ...tags,
        ["p", avery.pubkey, "", "owner"],
        ["p", priya.pubkey, "", "admin"],
      ],
    }),
  );
  await user.click(
    await screen.findByRole("menuitem", { name: "Remove from group" }),
  );
  await user.click(
    within(
      await screen.findByRole("alertdialog", {
        name: "Remove Priya Raman from Design reviews?",
      }),
    ).getByRole("button", { name: "Remove" }),
  );
  // The member list stays, with the error beside it.
  expect(
    await screen.findByRole("alert", {}, { timeout: 4000 }),
  ).toHaveTextContent(/Membership or permissions changed/);
  expect(screen.getByText("Priya Raman")).toBeVisible();
});

/** A person the open people picker offers. */
async function chooseable(name: string) {
  return vi.waitFor(
    () => {
      const option = document.querySelector<HTMLElement>(
        `[role="option"][aria-label="${name}"]`,
      );
      assert.exists(option);
      return option;
    },
    { timeout: 4000 },
  );
}

it("lets forward Tab leave the people picker once someone is chosen", async () => {
  const user = userEvent.setup();
  setup(design);
  await user.click(await screen.findByRole("button", { name: /Add people/ }));
  const dialog = await screen.findByRole("dialog", { name: "Add people" });
  const picker = within(dialog).getByRole("combobox");
  await user.type(picker, "Jordan");
  await user.click(await chooseable("Jordan Park"));
  expect(picker).toHaveFocus();
  await user.tab();
  expect(picker).not.toHaveFocus();
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
});

it("lets forward Tab leave the people picker in a new group", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(await screen.findByRole("button", { name: "New group" }));
  const dialog = await screen.findByRole("dialog", { name: "New group" });
  const picker = within(dialog).getByRole("combobox");
  await user.click(picker);
  await user.type(picker, "Jordan");
  await user.click(await chooseable("Jordan Park"));
  expect(picker).toHaveFocus();
  await user.tab();
  expect(picker).not.toHaveFocus();
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
});

it("keeps the unconfirmed warning when some adds fail and others are unconfirmed", async () => {
  const failed = jordan.pubkey;
  let operation: unknown;
  const memberAdministration = {
    refresh: async () => {},
    snapshot: () => ({
      status: "ready",
      authority: { roles: {} },
      operation,
    }),
    run: async (_group: string, change: { pubkey: string }) => {
      if (change.pubkey === failed) throw new Error("Relay said no.");
      // The relay never confirms this one.
      operation = undefined;
    },
  };
  const result = await addPeople(
    { memberAdministration } as unknown as RelaySession,
    design,
    [failed, priya.pubkey],
  );
  expect(result?.missed).toEqual([failed]);
  expect(result?.error).toContain("Couldn't add 1 of 2 people.");
  expect(result?.error).toContain("Some additions are unconfirmed.");
});
