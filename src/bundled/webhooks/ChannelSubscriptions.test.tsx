// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { channelSubscriptions } from "./ChannelSubscriptions";
import { rememberProviders } from "./integrations";
import { subscriptionId } from "./subscriptions";
import { INTEGRATION_SOURCE_TAG } from "./message-data";

const VIEWER = "1".repeat(64);
const PAGERDUTY = "2".repeat(64);
const GITHUB = "3".repeat(64);
const OTHER_OWNER = "4".repeat(64);
/** Stable like the session's profile snapshot; names the other owner. */
const knownProfiles = new Map([
  [OTHER_OWNER, { pubkey: OTHER_OWNER, name: "Rowan" }],
]);
const ARCHIVED = "6".repeat(64);
/** Text a reader sees: decorative avatars' initials are aria-hidden. */
const shown = (element: Element | undefined) => {
  const copy = element?.cloneNode(true) as Element | undefined;
  for (const hidden of copy?.querySelectorAll('[aria-hidden="true"]') ?? [])
    hidden.remove();
  return copy?.textContent ?? "";
};
const CHANNEL = "5b0c3a52-9d6e-4f0a-8a51-1f6f0c2d7e11";

type Revision = { id: string; content: string; tags: string[][] };

async function setup({
  strict = false,
  advertised = true,
  checking = false,
  syncing = false,
  manager = true,
  duplicateNames = false,
  includeBuildkite = false,
  policy = "anyone",
  policies = {} as Record<string, string | undefined>,
  policyReads = true,
  owners = {
    [PAGERDUTY]: VIEWER,
    [GITHUB]: OTHER_OWNER,
    [ARCHIVED]: VIEWER,
    ["7".repeat(64)]: VIEWER,
  } as Record<string, string>,
} = {}) {
  const revisions: Revision[] = [];
  const listeners = new Set<() => void>();
  const tag = (event: Revision, name: string) =>
    event.tags.find((entry) => entry[0] === name)?.[1];
  const heads = () => {
    const superseded = new Set(
      revisions.flatMap((event) =>
        event.tags
          .filter((entry) => entry[0] === "prev")
          .map((entry) => entry[1]),
      ),
    );
    return revisions.filter((event) => !superseded.has(event.id));
  };
  let snapshot: { status: string; events: Revision[]; error?: string } = {
    status: syncing ? "loading" : "live",
    events: [],
  };
  const publish = () => {
    snapshot = {
      status: "live",
      events: heads().filter((event) => tag(event, "op") !== "delete"),
    };
    for (const listener of listeners) listener();
  };
  const send = vi.fn(
    (event: { kind: number; content: string; tags: string[][] }) => {
      const candidate = {
        id: String(revisions.length + 1).padStart(64, "0"),
        content: event.content,
        tags: event.tags,
      };
      const head = heads().find(
        (entry) => tag(entry, "d") === tag(candidate, "d"),
      );
      const op = tag(candidate, "op");
      const expected = !head
        ? "create"
        : tag(head, "op") === "delete"
          ? "restore"
          : ["update", "delete"];
      if (
        ![expected].flat().includes(op as string) ||
        tag(candidate, "prev") !== head?.id
      )
        throw new Error(`conflict: ${op}`);
      revisions.push(candidate);
      publish();
      return candidate.id;
    },
  );
  const profile = (pubkey: string, name: string, owner: string) => ({
    pubkey,
    created_at: 1,
    content: JSON.stringify({ name, bot: true }),
    tags: [
      ["auth", owner, "", "f".repeat(128)],
      ["t", INTEGRATION_SOURCE_TAG],
    ],
  });
  const readRemote = vi.fn(async ([filter]: Record<string, unknown>[]) => {
    if ((filter?.kinds as number[] | undefined)?.[0] === 10100) {
      if (!policyReads) throw new Error("Policy read failed");
      return must(filter?.authors as string[] | undefined).flatMap((pubkey) => {
        const value = pubkey in policies ? policies[pubkey] : policy;
        return value
          ? [
              {
                kind: 10100,
                pubkey,
                created_at: 1,
                content: JSON.stringify({ channel_add_policy: value }),
              },
            ]
          : [];
      });
    }
    if (filter?.artifact === "history")
      return revisions.filter(
        (event) => tag(event, "d") === (filter["#d"] as string[])[0],
      );
    return [
      ...(duplicateNames
        ? [
            profile(GITHUB, "Webhook", OTHER_OWNER),
            profile(PAGERDUTY, "Webhook", VIEWER),
          ]
        : [
            profile(PAGERDUTY, "PagerDuty prod", VIEWER),
            profile(GITHUB, "GitHub repo", OTHER_OWNER),
          ]),
      ...(includeBuildkite
        ? [profile("7".repeat(64), "Buildkite", VIEWER)]
        : []),
      profile(ARCHIVED, "Archived webhook", VIEWER),
    ];
  });
  const deliveries = new Map<string, string>();
  const outbox = {
    supports: (kind: number) => kind === 45010,
    ready: async () => {},
    send,
    snapshot: () =>
      [...deliveries].map(([id, delivery]) => ({ event: { id }, delivery })),
    subscribe: () => () => {},
    retry: vi.fn((id: string) => void deliveries.delete(id)),
    dismiss: vi.fn(async (id: string) => void deliveries.delete(id)),
  };
  let operation: object | undefined;
  const roles: Record<string, string> = {};
  let key = "";
  let cached: object | undefined;
  const state = () => {
    const next = JSON.stringify([roles, operation]);
    if (next !== key || !cached) {
      key = next;
      cached = {
        status: "ready",
        authority: { roles: { ...roles }, canManage: manager },
        operation,
      };
    }
    return cached;
  };
  const memberAdministration = {
    available: true,
    subscribe: () => () => {},
    refresh: vi.fn(async () => {}),
    snapshot: () => state(),
    run: vi.fn(
      async (_channel: string, change: { pubkey: string; role: string }) => {
        if (change.role === "remove") delete roles[change.pubkey];
        else roles[change.pubkey] = change.role;
        operation = { change, status: "confirmed" };
      },
    ),
  };
  const channels = { channels: [{ id: CHANNEL, channelType: "stream" }] };
  const archiveListeners = new Set<() => void>();
  let archived = [ARCHIVED];
  let archiveSnapshot = { status: "ready", archived };
  const archives = {
    snapshot: () => archiveSnapshot,
    subscribe(listener: () => void) {
      archiveListeners.add(listener);
      return () => archiveListeners.delete(listener);
    },
    ensure: async () => {},
    async refresh() {
      archiveSnapshot = { status: "ready", archived };
      for (const listener of archiveListeners) listener();
    },
  };
  const profileListeners = new Set<() => void>();
  const session = {
    viewer: VIEWER,
    archives,
    readRemote,
    profiles: {
      snapshot: () => knownProfiles,
      subscribe: (listener: () => void) => {
        profileListeners.add(listener);
        return () => profileListeners.delete(listener);
      },
      ensure: async () => {},
      owner: (pubkey: string) => owners[pubkey],
    },
    channels: { list: () => channels, subscribeList: () => () => {} },
    memberAdministration,
    artifacts: {
      sync: () => {
        let disposed = false;
        const dead = { status: "loading", events: [] };
        return {
          snapshot: () => (disposed ? dead : snapshot),
          subscribe: (listener: () => void) => {
            if (disposed) return () => {};
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          dispose: () => {
            disposed = true;
          },
        };
      },
    },
    outbox,
  };
  const connection = {
    status: "ready",
    scope: "s",
    generation: 1,
    origin: "wss://relay.example.org",
    session,
  };
  const discover = vi.fn(() =>
    checking
      ? new Promise<string | null>(() => {})
      : Promise.resolve(advertised ? "https://relay.example.org" : null),
  );
  const { Panel, Launcher } = channelSubscriptions({
    relay: { snapshot: () => connection, subscribe: () => () => {} },
    host: { webhookGateway: { discover } },
  } as never);
  const panel = (
    <>
      <Launcher
        context={{ scope: "s", channelId: CHANNEL } as never}
        pressed={false}
        toggle={() => {}}
        available={() => true}
        canOpen={() => true}
        open={() => true}
      />
      <Panel
        target=""
        close={() => {}}
        channelContext={
          { scope: "s", channelId: CHANNEL, channelName: "ops" } as never
        }
      />
    </>
  );
  render(strict ? <StrictMode>{panel}</StrictMode> : panel);
  await act(async () => {});
  const subscribed = async (agent: string, filter: string) => {
    const d = await subscriptionId(CHANNEL, agent);
    const current = heads().find((event) => tag(event, "d") === d);
    revisions.push({
      id: String(revisions.length + 1).padStart(64, "e"),
      content: JSON.stringify({ version: 1, filter }),
      tags: [
        ["d", d],
        ["h", CHANNEL],
        ["type", "webhook.subscription"],
        ["op", current ? "update" : "create"],
        ...(current ? [["prev", current.id]] : []),
        ["p", agent],
      ],
    });
  };
  return {
    session,
    send,
    readRemote,
    memberAdministration,
    outbox,
    deliveries,
    revisions,
    publish: () => act(() => publish()),
    interrupt: (error: string) =>
      act(() => {
        snapshot = { ...snapshot, status: "stale", error };
        for (const listener of listeners) listener();
      }),
    subscribed,
    discover,
    forgetOwner: (agent: string) =>
      act(() => {
        delete owners[agent];
        for (const listener of profileListeners) listener();
      }),
    archiveOnRelay: (agent: string) => {
      archived = [...archived, agent];
    },
  };
}

const sent = (
  send: Awaited<ReturnType<typeof setup>>["send"],
  index: number,
) => {
  const event = must(send.mock.calls[index]?.[0]);
  return { ...Object.fromEntries(event.tags), content: event.content };
};
const rows = () =>
  within(
    screen.getByRole("region", { name: "Channel integrations", hidden: true }),
  ).queryAllByRole("listitem", { hidden: true });
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string) => fireEvent.click(button(name));
async function openAdd() {
  click("Add integration");
  await screen.findByRole("dialog", { name: /Add integration.*#ops/ });
}
const saved = async () => {
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await screen.findByRole("button", { name: "Edit" });
};
function must<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("missing");
  return value;
}
const combobox = (name: string) => screen.getByRole("combobox", { name });
async function optionsOf(name: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("combobox", { name }));
  const found = (await screen.findAllByRole("option")).map(
    (option) => option.getAttribute("aria-label") ?? option.textContent,
  );
  const search = await screen.findByRole("combobox", { name: "Search" });
  await waitFor(() => expect(document.activeElement).toBe(search));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
  return found;
}
async function choose(name: string, option: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("combobox", { name }));
  await user.click(await screen.findByRole("option", { name: option }));
}

async function prepare(name = "PagerDuty prod (Owned by you)") {
  await openAdd();
  await choose("Integration", name);
  fireEvent.click(screen.getByRole("checkbox", { name: "All events" }));
}
async function unsubscribe() {
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove integration" }));
}
afterEach(cleanup);

it("labels owners from verified attestations, not a profile's auth tag", async () => {
  await setup({ owners: { [GITHUB]: OTHER_OWNER } });
  await openAdd();
  expect(await optionsOf("Integration")).toEqual([
    `GitHub repo (Owned by Rowan)`,
    "PagerDuty prod (No verified owner)",
  ]);
});

it("subscribes an integration, edits its filter, unsubscribes and subscribes again", async () => {
  const { send, readRemote, memberAdministration, interrupt, publish } =
    await setup();
  expect(screen.queryByRole("dialog")).toBeNull();
  await openAdd();
  expect(rows()).toHaveLength(0);
  expect(await optionsOf("Integration")).toEqual([
    "PagerDuty prod (Owned by you)",
    `GitHub repo (Owned by Rowan)`,
  ]);

  expect(screen.queryByRole("button", { name: "Add to channel" })).toBeNull();
  await choose("Integration", "PagerDuty prod (Owned by you)");
  fireEvent.click(screen.getByRole("checkbox", { name: "All events" }));
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await saved();
  expect(memberAdministration.run).toHaveBeenCalledWith(CHANNEL, {
    pubkey: PAGERDUTY,
    expectedRole: "absent",
    role: "member",
  });
  expect(sent(send, 0)).toMatchObject({
    op: "create",
    h: CHANNEL,
    p: PAGERDUTY,
    type: "webhook.subscription",
    content: JSON.stringify({ version: 1, filter: "true" }),
  });
  expect(sent(send, 0)).not.toHaveProperty("prev");
  expect(readRemote).toHaveBeenCalledWith([
    expect.objectContaining({ artifact: "history" }),
  ]);
  expect(shown(rows()[0])).toMatch(/PagerDuty prod.*Owned by you.*every event/);
  click("Edit");
  expect(
    screen
      .getByRole("checkbox", { name: "All events" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(button("Save changes").disabled).toBe(true);
  click("Advanced");
  const rule = 'payload.event.data.urgency == "high"';
  fireEvent.change(screen.getByRole("textbox", { name: "Filter" }), {
    target: { value: rule },
  });
  click("Save changes");
  await saved();
  expect(sent(send, 1)).toMatchObject({
    op: "update",
    prev: send.mock.results[0]?.value,
    content: JSON.stringify({ version: 1, filter: rule }),
  });
  expect(memberAdministration.run).toHaveBeenCalledTimes(1);
  click("Edit");
  click("Back to filters");
  click("Advanced");
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Filter" }).value,
  ).toBe(rule);
  click("Back to filters");
  fireEvent.click(screen.getByRole("checkbox", { name: "All events" }));
  click("Advanced");
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Filter" }).value,
  ).toBe("true");
  click("Cancel");
  await unsubscribe();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(rows()).toHaveLength(0);
  interrupt("resync: channel access changed");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("No integrations yet")).toBeTruthy();
  interrupt("error: the relay is unavailable");
  expect(screen.getByRole("alert").textContent).toContain("unavailable");
  publish();
  expect(sent(send, 2)).toEqual({
    ar: "1",
    d: sent(send, 0).d,
    h: CHANNEL,
    type: "webhook.subscription",
    op: "delete",
    prev: send.mock.results[1]?.value,
    content: "",
  });
  expect(memberAdministration.run).toHaveBeenCalledTimes(2);
  expect(memberAdministration.run).toHaveBeenLastCalledWith(CHANNEL, {
    pubkey: PAGERDUTY,
    expectedRole: "member",
    role: "remove",
  });

  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await saved();
  expect(sent(send, 3)).toMatchObject({
    op: "restore",
    prev: send.mock.results[2]?.value,
    content: JSON.stringify({ version: 1, filter: "true" }),
  });
  expect(memberAdministration.run).toHaveBeenCalledTimes(3);
  expect(memberAdministration.run).toHaveBeenLastCalledWith(CHANNEL, {
    pubkey: PAGERDUTY,
    expectedRole: "absent",
    role: "member",
  });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("removes a newly added integration from the channel when its subscription can't be published", async () => {
  const { send, readRemote, memberAdministration } = await setup();
  await prepare();
  const read = must(readRemote.getMockImplementation());
  readRemote.mockImplementation(async (filters) => {
    if (filters[0]?.artifact === "history")
      throw new Error("History is unavailable.");
    return read(filters);
  });
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "History is unavailable.",
  );
  expect(send).not.toHaveBeenCalled();
  expect(
    memberAdministration.run.mock.calls.map(([, change]) => change),
  ).toEqual([
    { pubkey: PAGERDUTY, expectedRole: "absent", role: "member" },
    { pubkey: PAGERDUTY, expectedRole: "member", role: "remove" },
  ]);
});

it("keeps a subscription whose acknowledgement was lost when the writer has it", async () => {
  const { send, outbox, deliveries, memberAdministration } = await setup();
  await prepare();
  const publish = must(send.getMockImplementation());
  send.mockImplementationOnce((event) => {
    const id = publish(event);
    deliveries.set(id, "unknown");
    return id;
  });
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await saved();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(outbox.retry).not.toHaveBeenCalled();
  expect(outbox.dismiss).toHaveBeenCalledWith(send.mock.results[0]?.value);
  expect(
    memberAdministration.run.mock.calls.map(([, change]) => change.role),
  ).toEqual(["member"]);
});

it("keeps the integration in the channel while a new subscription's outcome stays unknown", async () => {
  const { send, outbox, deliveries, memberAdministration } = await setup();
  await prepare();
  const id = "f".repeat(64);
  send.mockImplementationOnce(() => {
    deliveries.set(id, "unknown");
    return id;
  });
  outbox.retry.mockImplementationOnce(() => {});
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /^The relay didn't confirm the channel subscription\. The integration stays in the channel's members/,
  );
  expect(outbox.retry).toHaveBeenCalledWith(id);
  expect(
    memberAdministration.run.mock.calls.map(([, change]) => change.role),
  ).toEqual(["member"]);
});

it("removes a newly added integration once a retry of its unconfirmed subscription is refused", async () => {
  const { send, outbox, deliveries, memberAdministration } = await setup();
  await prepare();
  const id = "f".repeat(64);
  send.mockImplementationOnce(() => {
    deliveries.set(id, "unknown");
    return id;
  });
  outbox.retry.mockImplementationOnce(() => void deliveries.set(id, "failed"));
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The relay didn't accept the channel subscription.",
  );
  expect(
    memberAdministration.run.mock.calls.map(([, change]) => change.role),
  ).toEqual(["member", "remove"]);
});

it("removes the integration from the channel before deleting its subscription, so a failed delete can be retried", async () => {
  const { send, memberAdministration } = await setup();
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await saved();
  const publish = must(send.getMockImplementation());
  send.mockImplementationOnce(() => {
    throw new Error("The relay is unavailable.");
  });
  await unsubscribe();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The relay is unavailable.",
  );
  expect(memberAdministration.run).toHaveBeenLastCalledWith(CHANNEL, {
    pubkey: PAGERDUTY,
    expectedRole: "member",
    role: "remove",
  });
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  send.mockImplementation(publish);
  fireEvent.click(screen.getByRole("button", { name: "Remove integration" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(rows()).toHaveLength(0);
  expect(sent(send, send.mock.calls.length - 1)).toMatchObject({
    op: "delete",
  });
  expect(memberAdministration.run).toHaveBeenCalledTimes(2);
});

it("distinguishes duplicate integration names by owner and puts yours first", async () => {
  const { send } = await setup({ duplicateNames: true });
  await openAdd();
  expect(await optionsOf("Integration")).toEqual([
    "Webhook (Owned by you)",
    "Webhook (Owned by Rowan)",
  ]);
  await choose("Integration", "Webhook (Owned by Rowan)");
  expect(combobox("Service")).toBeTruthy();
  expect(button("Add to channel").disabled).toBe(true);
  click("Advanced");
  fireEvent.change(screen.getByRole("textbox", { name: "Filter" }), {
    target: { value: "false" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await saved();
  expect(shown(must(rows()[0]))).toContain("Owned by Rowan");
  expect(sent(send, 0)).toMatchObject({
    p: GITHUB,
    content: JSON.stringify({ version: 1, filter: "false" }),
  });
});

it("keeps your chosen integration if a profile refresh changes the order before subscribing", async () => {
  const { send, memberAdministration, forgetOwner } = await setup({
    duplicateNames: true,
  });
  await prepare("Webhook (Owned by you)");
  expect(screen.getByText("Owned by you")).toBeTruthy();
  forgetOwner(PAGERDUTY);
  expect(await optionsOf("Integration")).toEqual([
    "Webhook (Owned by Rowan)",
    "Webhook (No verified owner)",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await saved();
  expect(memberAdministration.run).toHaveBeenCalledWith(CHANNEL, {
    pubkey: PAGERDUTY,
    expectedRole: "absent",
    role: "member",
  });
  expect(sent(send, 0)).toMatchObject({
    p: PAGERDUTY,
    content: JSON.stringify({ version: 1, filter: "true" }),
  });
});

it("offers no integration to subscribe until the channel's subscriptions have loaded", async () => {
  const { publish, subscribed } = await setup({ syncing: true });
  expect(screen.queryByRole("button", { name: "Add integration" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Integration" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add to channel" })).toBeNull();
  await subscribed(PAGERDUTY, "false");
  await publish();
  await openAdd();
  expect(await optionsOf("Integration")).toEqual([
    `GitHub repo (Owned by Rowan)`,
  ]);
});

it("refuses to add an integration whose subscription already exists", async () => {
  const { send, subscribed, memberAdministration } = await setup();
  await prepare();
  await subscribed(PAGERDUTY, "false");
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "This integration is already subscribed here.",
  );
  expect(send).not.toHaveBeenCalled();
  expect(
    memberAdministration.run.mock.calls.map(([, change]) => change.role),
  ).toEqual(["member"]);
});

it("edits the intended row and keeps a draft across unrelated live updates", async () => {
  const { subscribed, publish, send } = await setup({ strict: true });
  await subscribed(PAGERDUTY, "true");
  await publish();
  click("Edit");
  click("Advanced");
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Filter",
  });
  fireEvent.change(field, { target: { value: "false" } });
  await subscribed(GITHUB, "true");
  await publish();
  expect(field.value).toBe("false");
  click("Save changes");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent(send, 0).p).toBe(PAGERDUTY);
  expect(rows()).toHaveLength(2);
  for (const row of rows()) {
    expect(within(row).getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Remove" })).toBeTruthy();
  }
  const pager = must(rows().find((row) => shown(row).includes("PagerDuty")));
  fireEvent.click(within(pager).getByRole("button", { name: "Edit" }));
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Filter",
  });
  fireEvent.change(draft, {
    target: { value: 'event.type == "incident.triggered"' },
  });
  expect(button("Save changes").disabled).toBe(false);
  await subscribed(PAGERDUTY, "true");
  await publish();
  expect(screen.getByRole("alert").textContent).toMatch(/changed/);
  expect(draft.value).toBe('event.type == "incident.triggered"');
  expect(button("Save changes").disabled).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  click("Cancel");
  await openAdd();
  await screen.findByText(/All available integrations/);
  expect(screen.queryByRole("button", { name: "Add to channel" })).toBeNull();
});

it("offers the PagerDuty builder and reopens its saved expression", async () => {
  await setup();
  await openAdd();
  await choose("Integration", "PagerDuty prod (Owned by you)");
  await choose("Urgency", "High");
  fireEvent.change(screen.getByLabelText("Services"), {
    target: { value: "Storefront, Billing" },
  });
  expect(
    screen.getByText(/#ops.*high-urgency.*Storefront.*Billing/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await saved();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "Services" }).value,
  ).toBe("Storefront, Billing");
  expect(combobox("Urgency").textContent).toBe("High");
});

it("leaves newly archived integrations out of the picker and lets a manager only remove them", async () => {
  const { archiveOnRelay } = await setup();
  await prepare("GitHub repo (Owned by Rowan)");
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await saved();
  archiveOnRelay(PAGERDUTY);
  archiveOnRelay(GITHUB);
  await openAdd();
  await screen.findByText(/All available integrations/);
  expect(screen.queryByRole("combobox", { name: "Integration" })).toBeNull();
  click("Cancel");
  expect(shown(rows()[0])).toMatch(/GitHub repo.*was deleted/);
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  await unsubscribe();
  await waitFor(() => expect(rows()).toHaveLength(0));
});

it("hides the launcher and the subscriptions when the community advertises no webhook gateway", async () => {
  const { discover } = await setup();
  expect(screen.getByRole("button", { name: "Integrations" })).toBeTruthy();
  cleanup();
  await setup({ advertised: false });
  expect(discover).toHaveBeenCalledWith("https://relay.example.org");
  expect(screen.queryByRole("button", { name: "Integrations" })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe(
    "This community doesn't have a webhook gateway.",
  );
  expect(screen.queryByRole("button", { name: "Add integration" })).toBeNull();
});

it("says it is checking while the gateway lookup is pending", async () => {
  await setup({ checking: true });
  expect(screen.queryByRole("button", { name: "Integrations" })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe(
    "Checking for a webhook gateway…",
  );
});

it("shows subscriptions read-only to someone who can't manage the channel", async () => {
  const { memberAdministration, send, subscribed, publish } = await setup({
    manager: false,
  });
  await subscribed(PAGERDUTY, "true");
  const custom = 'payload.action == "opened" && payload.number > 10';
  await subscribed(GITHUB, custom);
  await publish();
  expect(rows().map(shown)).toContainEqual(
    expect.stringMatching(/PagerDuty prod.*every event/),
  );
  fireEvent.click(screen.getByText("Advanced filter"));
  expect(screen.getByText(custom)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  await screen.findByText(
    "Only a channel manager can change this channel's integrations.",
  );
  expect(screen.queryByRole("button", { name: "Add integration" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add to channel" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Integration" })).toBeNull();
  expect(memberAdministration.run).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("starts with matching filters, allows a correction and resets when the sender changes", async () => {
  await setup({ includeBuildkite: true });
  await openAdd();
  await choose("Integration", "GitHub repo (Owned by Rowan)");
  expect(button("Add to channel").disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Repository"), {
    target: { value: "example-org/app" },
  });
  expect(screen.getByText(/#ops.*pull request.*example-org\/app/)).toBeTruthy();
  await choose("Change service", "Buildkite");
  fireEvent.change(screen.getByLabelText("Pipelines"), {
    target: { value: "checkout" },
  });
  expect(button("Add to channel").disabled).toBe(false);
  await choose("Integration", "Buildkite (Owned by you)");
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "Pipelines" }).value,
  ).toBe("");
  expect(button("Add to channel").disabled).toBe(true);
});

it("pastes, deduplicates and edits several pipelines with a common branch and result", async () => {
  const { send, session } = await setup({ duplicateNames: true });
  rememberProviders(session as never, [
    { source_agent: PAGERDUTY, provider: "buildkite" },
  ]);
  await openAdd();
  await choose("Integration", "Webhook (Owned by you)");
  expect(screen.queryByRole("combobox", { name: "Change service" })).toBeNull();
  const user = userEvent.setup();
  const input = screen.getByLabelText("Pipelines");
  await user.click(input);
  await user.paste(
    "https://buildkite.com/example-org/checkout/builds/13\nbilling, checkout",
  );
  expect(button("Remove checkout")).toBeTruthy();
  expect(combobox("When").textContent).toBe("Failed builds");
  expect(
    screen.getByText(/#ops.*checkout or billing.*fails.*any branch/),
  ).toBeTruthy();
  const all = screen.getByRole("checkbox", { name: "All events" });
  await user.click(all);
  expect(screen.getByText(/#ops.*every event/)).toBeTruthy();
  await user.click(all);
  expect(button("Remove billing")).toBeTruthy();
  await user.click(input);
  await user.paste("another, https://example.org/invalid");
  expect(button("Add to channel").disabled).toBe(true);
  fireEvent.change(input, { target: { value: "reports" } });
  await user.keyboard("{Enter}");
  fireEvent.change(screen.getByLabelText("Branch"), {
    target: { value: "main" },
  });
  await choose("When", "Blocked builds");
  click("Add to channel");
  await saved();
  expect(shown(rows()[0])).toMatch(
    /checkout, billing, or reports is blocked on main/,
  );
  click("Edit");
  expect(combobox("When").textContent).toBe("Blocked builds");
  click("Remove checkout");
  expect(
    screen.getByText(/#ops.*billing or reports.*blocked.*main/),
  ).toBeTruthy();
  click("Save changes");
  await saved();
  expect(JSON.parse(sent(send, 1).content).filter).toContain(
    'payload.pipeline.slug in ["billing","reports"]',
  );
  expect(shown(rows()[0])).not.toContain("checkout");
});

it("explains disabled invitations before trying to add a sender", async () => {
  const { memberAdministration } = await setup({ policy: "nobody" });
  await openAdd();
  await choose("Integration", "PagerDuty prod (Owned by you)");
  await screen.findByText(/disabled new invitations/);
  expect(screen.queryByRole("button", { name: "Add to channel" })).toBeNull();
  expect(memberAdministration.run).not.toHaveBeenCalled();
});

it("warns about an owner-only sender but leaves the decision to the relay", async () => {
  await setup({ policy: "owner_only" });
  await openAdd();
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Show all integrations/ }),
  );
  await choose("Integration", "GitHub repo (Owned by Rowan)");
  await screen.findByText(/Only its owner, or someone they made an admin/);
  await screen.findByRole("button", { name: "Add to channel" });
});

it("lists your integrations and ones shared for reuse, and the rest only on request", async () => {
  const { send, readRemote } = await setup({
    includeBuildkite: true,
    owners: {
      [PAGERDUTY]: OTHER_OWNER,
      [GITHUB]: OTHER_OWNER,
      ["7".repeat(64)]: VIEWER,
    },
    policies: {
      [PAGERDUTY]: "anyone",
      [GITHUB]: undefined,
      ["7".repeat(64)]: undefined,
    },
  });
  const policyReads = () =>
    readRemote.mock.calls.flatMap(([[filter]]) =>
      (filter?.kinds as number[] | undefined)?.[0] === 10100
        ? [filter?.authors]
        : [],
    );
  expect(policyReads()).toEqual([]);
  await openAdd();
  expect(await optionsOf("Integration")).toEqual([
    "Buildkite (Owned by you)",
    "PagerDuty prod (Owned by Rowan)",
  ]);
  expect(policyReads()).toEqual([[GITHUB, PAGERDUTY].sort()]);
  const showAll = screen.getByRole("checkbox", {
    name: /Show all integrations/,
  });
  fireEvent.click(showAll);
  await choose("Integration", "GitHub repo (Owned by Rowan)");
  // It was the only one hidden, but the checkbox stays while it's on.
  expect(showAll.isConnected).toBe(true);
  // Hiding the rest again keeps the one already chosen.
  fireEvent.click(showAll);
  expect(await optionsOf("Integration")).toContain(
    "GitHub repo (Owned by Rowan)",
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "All events" }));
  click("Add to channel");
  await saved();
  expect(sent(send, 0)).toMatchObject({ p: GITHUB });
});

it("offers every integration when none is shared yet or the relay can't say", async () => {
  const owners = { [PAGERDUTY]: OTHER_OWNER, [GITHUB]: OTHER_OWNER };
  const everything = [
    "GitHub repo (Owned by Rowan)",
    "PagerDuty prod (Owned by Rowan)",
  ];
  await setup({ owners, policy: "" });
  await openAdd();
  await screen.findByText(/No other integrations here are listed/);
  expect(screen.queryByRole("combobox", { name: "Integration" })).toBeNull();
  fireEvent.click(
    screen.getByRole("checkbox", { name: /Show all integrations/ }),
  );
  expect(await optionsOf("Integration")).toEqual(everything);
  cleanup();
  await setup({ owners, policyReads: false });
  await openAdd();
  expect(await optionsOf("Integration")).toEqual(everything);
  expect(
    screen.queryByRole("checkbox", { name: /Show all integrations/ }),
  ).toBeNull();
});
