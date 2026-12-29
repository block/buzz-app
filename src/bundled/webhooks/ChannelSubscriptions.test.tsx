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
import { abbreviatedPublicKey } from "../../shared/identity/public-key";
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
  liveTest = false,
  policy = "anyone",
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
  let snapshot = {
    status: syncing ? "loading" : "live",
    events: [] as Revision[],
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
    if ((filter?.kinds as number[] | undefined)?.[0] === 10100)
      return [
        {
          kind: 10100,
          pubkey: (filter?.authors as string[] | undefined)?.[0],
          content: JSON.stringify({ channel_add_policy: policy }),
        },
      ];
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
      ...(liveTest
        ? [profile("7".repeat(64), "Test - Buildkite", VIEWER)]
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
    revisions.push({
      id: "e".repeat(64),
      content: JSON.stringify({ version: 1, filter }),
      tags: [
        ["d", await subscriptionId(CHANNEL, agent)],
        ["h", CHANNEL],
        ["type", "webhook.subscription"],
        ["op", "create"],
        ["p", agent],
      ],
    });
  };
  return {
    send,
    readRemote,
    memberAdministration,
    outbox,
    deliveries,
    revisions,
    publish: () => act(() => publish()),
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
const list = () => screen.getByRole("navigation", { name: "Integrations" });
const rows = () =>
  within(list())
    .queryAllByRole("button")
    .filter((button) => !button.hasAttribute("data-add"));

function must<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("missing");
  return value;
}
const combobox = (name: string) => screen.getByRole("combobox", { name });
async function optionsOf(name: string) {
  const user = userEvent.setup();
  await user.click(combobox(name));
  const found = (await screen.findAllByRole("option")).map(
    (option) => option.getAttribute("aria-label") ?? option.textContent,
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
  return found;
}
async function choose(name: string, option: string) {
  const user = userEvent.setup();
  await user.click(combobox(name));
  await user.click(await screen.findByRole("option", { name: option }));
}

async function prepare(
  name = "PagerDuty prod (Owned by you)",
  mode = "All events",
) {
  await choose("Integration", name);
  await choose("Which updates?", mode);
}
async function unsubscribe() {
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove integration" }));
}
afterEach(cleanup);

it("labels owners from verified attestations, not a profile's auth tag", async () => {
  await setup({ owners: { [GITHUB]: OTHER_OWNER } });
  await screen.findByRole("combobox", { name: "Integration" });
  expect(await optionsOf("Integration")).toEqual([
    "PagerDuty prod (No verified owner)",
    `GitHub repo (Owned by Rowan)`,
  ]);
});

it("subscribes an integration, edits its filter, unsubscribes and subscribes again", async () => {
  const { send, readRemote, memberAdministration } = await setup();
  await screen.findByRole("combobox", { name: "Integration" });
  expect(screen.getByRole("region", { name: "Add integration" })).toBeTruthy();
  expect(rows()).toHaveLength(0);
  expect(await optionsOf("Integration")).toEqual([
    "PagerDuty prod (Owned by you)",
    `GitHub repo (Owned by Rowan)`,
  ]);

  const chosen = "true";
  expect(screen.queryByRole("button", { name: "Add to channel" })).toBeNull();
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await screen.findByRole("region", { name: "Integration detail" });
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
    content: JSON.stringify({ version: 1, filter: chosen }),
  });
  expect(sent(send, 0)).not.toHaveProperty("prev");
  expect(readRemote).toHaveBeenCalledWith([
    expect.objectContaining({ artifact: "history" }),
  ]);
  expect(rows().map(shown)).toEqual(["PagerDuty prodOwned by you"]);
  expect(rows()[0]?.getAttribute("aria-current")).toBe("true");
  expect(
    screen.getByRole("heading", { level: 3, name: "PagerDuty prod" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(combobox("Which updates?").textContent).toBe("All events");
  expect(
    (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  await choose("Which updates?", "Advanced");
  fireEvent.change(screen.getByRole("textbox", { name: "Filter" }), {
    target: { value: 'payload.event.data.urgency == "high"' },
  });
  expect(
    (screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText(/#ops.*advanced rule/);
  expect(sent(send, 1)).toMatchObject({
    op: "update",
    prev: send.mock.results[0]?.value,
  });
  expect(memberAdministration.run).toHaveBeenCalledTimes(1);
  await screen.findByRole("button", { name: "Edit" });
  await unsubscribe();
  await screen.findByRole("region", { name: "Add integration" });
  expect(rows()).toHaveLength(0);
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
  await waitFor(() => expect(rows()).toHaveLength(1));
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
  await screen.findByRole("region", { name: "Integration detail" });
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
  await screen.findByRole("region", { name: "Integration detail" });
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
  expect(rows()).toHaveLength(1);
  send.mockImplementation(publish);
  fireEvent.click(screen.getByRole("button", { name: "Remove integration" }));
  await screen.findByRole("region", { name: "Add integration" });
  expect(rows()).toHaveLength(0);
  expect(sent(send, send.mock.calls.length - 1)).toMatchObject({
    op: "delete",
  });
  expect(memberAdministration.run).toHaveBeenCalledTimes(2);
});

it("distinguishes duplicate integration names by owner and puts yours first", async () => {
  const { send } = await setup({ duplicateNames: true });
  await screen.findByRole("combobox", { name: "Integration" });
  expect(await optionsOf("Integration")).toEqual([
    "Webhook (Owned by you)",
    "Webhook (Owned by Rowan)",
  ]);
  await prepare("Webhook (Owned by Rowan)", "Advanced");
  fireEvent.change(screen.getByRole("textbox", { name: "Filter" }), {
    target: { value: "false" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await screen.findByRole("region", { name: "Integration detail" });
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
  await screen.findByRole("combobox", { name: "Integration" });
  await prepare("Webhook (Owned by you)");
  expect(screen.getByText("Owned by you")).toBeTruthy();
  forgetOwner(PAGERDUTY);
  expect(await optionsOf("Integration")).toEqual([
    "Webhook (Owned by Rowan)",
    "Webhook (No verified owner)",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await screen.findByRole("region", { name: "Integration detail" });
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
  await screen.findByText("Loading integrations…");
  expect(screen.queryByRole("combobox", { name: "Integration" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add to channel" })).toBeNull();
  await subscribed(PAGERDUTY, "false");
  await publish();
  fireEvent.click(
    within(list()).getByRole("button", { name: "+ Add integration" }),
  );
  await screen.findByRole("combobox", { name: "Integration" });
  expect(await optionsOf("Integration")).toEqual([
    `GitHub repo (Owned by Rowan)`,
  ]);
});

it("refuses to add an integration whose subscription already exists", async () => {
  const { send, subscribed, memberAdministration } = await setup();
  await screen.findByRole("combobox", { name: "Integration" });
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

it("keeps a detail pane with its own buttons when every integration is already subscribed", async () => {
  await setup();
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await screen.findByRole("region", { name: "Integration detail" });
  fireEvent.click(
    within(list()).getByRole("button", { name: "+ Add integration" }),
  );
  await choose("Integration", "GitHub repo (Owned by Rowan)");
  expect(
    (
      screen.getByRole("button", {
        name: "Add to channel",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  await choose("Which updates?", "All events");
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(
    screen.getByRole("heading", { level: 3, name: "GitHub repo" }),
  ).toBeTruthy();

  fireEvent.click(
    within(list()).getByRole("button", { name: "+ Add integration" }),
  );
  expect(
    screen.getByText("All available integrations are already in this channel."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add to channel" })).toBeNull();

  fireEvent.click(must(rows()[0]));
  expect(
    screen.getByRole("heading", { level: 3, name: "PagerDuty prod" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  fireEvent.click(must(rows()[1]));
  expect(
    screen.getByRole("heading", { level: 3, name: "GitHub repo" }),
  ).toBeTruthy();
});

it("offers the PagerDuty builder and reopens its saved expression", async () => {
  await setup();
  await choose("Integration", "PagerDuty prod (Owned by you)");
  await choose("Urgency", "High");
  fireEvent.change(screen.getByLabelText("Services"), {
    target: { value: "Storefront, Billing" },
  });
  expect(
    screen.getByText(/#ops.*high-urgency.*Storefront.*Billing/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await screen.findByRole("region", { name: "Integration detail" });
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(combobox("Which updates?").textContent).toBe("PagerDuty incidents");
  expect(combobox("Urgency").textContent).toBe("High");
});

it("keeps a live subscription view under StrictMode's simulated remount", async () => {
  await setup({ strict: true });
  await waitFor(() =>
    expect(within(list()).getByRole("heading").textContent).toBe(
      "0 integrations",
    ),
  );
  await screen.findByRole("combobox", { name: "Integration" });
});

it("checks for newly archived integrations when opening the picker", async () => {
  const { archiveOnRelay } = await setup({ liveTest: true });
  await screen.findByRole("combobox", { name: "Integration" });
  await prepare("GitHub repo (Owned by Rowan)");
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await screen.findByRole("region", { name: "Integration detail" });
  archiveOnRelay(PAGERDUTY);
  fireEvent.click(
    within(list()).getByRole("button", { name: "+ Add integration" }),
  );
  await screen.findByText(/Only tests/);
  expect(screen.queryByRole("combobox", { name: "Integration" })).toBeNull();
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
  expect(screen.queryByRole("navigation", { name: "Integrations" })).toBeNull();
});

it("says it is checking while the gateway lookup is pending", async () => {
  await setup({ checking: true });
  expect(screen.queryByRole("button", { name: "Integrations" })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe(
    "Checking for a webhook gateway…",
  );
});

it("shows subscriptions read-only to someone who can't manage the channel", async () => {
  const { memberAdministration, send } = await setup({ manager: false });
  await screen.findByText(
    "Only a channel manager can change this channel's integrations.",
  );
  expect(
    screen.queryByRole("button", { name: "+ Add integration" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Add to channel" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Integration" })).toBeNull();
  expect(memberAdministration.run).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("keeps test senders out of ordinary choices and clears filters on a sender change", async () => {
  const { send } = await setup({ liveTest: true });
  expect(await optionsOf("Integration")).not.toContain(
    "Test - Buildkite (Owned by you)",
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Show tests" }));
  await choose("Integration", "Test - Buildkite (Owned by you)");
  const button = screen.getByRole<HTMLButtonElement>("button", {
    name: "Add to channel",
  });
  expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Which pipeline?"), {
    target: { value: "https://buildkite.com/example-org/checkout/builds/13" },
  });
  fireEvent.change(screen.getByLabelText("Branch"), {
    target: { value: "main" },
  });
  expect(button.disabled).toBe(false);
  expect(screen.getByText(/#ops.*fails on main.*checkout/)).toBeTruthy();
  expect(
    screen.getByText(must(abbreviatedPublicKey("7".repeat(64)))),
  ).toBeTruthy();
  await choose("Integration", "GitHub repo (Owned by Rowan)");
  expect(screen.queryByLabelText("Which pipeline?")).toBeNull();
  expect(screen.getByLabelText("Repository")).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Add to channel" })
      .disabled,
  ).toBe(true);
  fireEvent.change(screen.getByLabelText("Repository"), {
    target: { value: "example-org/app" },
  });
  expect(screen.getByText(/#ops.*pull request.*example-org\/app/)).toBeTruthy();
  await choose("Which updates?", "Buildkite builds");
  expect(screen.getByText(/differs from the integration/)).toBeTruthy();
  await choose("Integration", "Test - Buildkite (Owned by you)");
  fireEvent.change(screen.getByLabelText("Which pipeline?"), {
    target: { value: "checkout" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add to channel" }));
  await screen.findByRole("region", { name: "Integration detail" });
  expect(screen.getByText(/#ops.*fails on any branch.*checkout/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "Which pipeline?" })
      .value,
  ).toBe("checkout");
  expect(combobox("When").textContent).toBe("Failed builds");
  expect(sent(send, 0).p).toBe("7".repeat(64));
});

it("explains disabled invitations before trying to add a sender", async () => {
  const { memberAdministration } = await setup({ policy: "nobody" });
  await choose("Integration", "PagerDuty prod (Owned by you)");
  await screen.findByText(/disabled new invitations/);
  expect(screen.queryByRole("button", { name: "Add to channel" })).toBeNull();
  expect(memberAdministration.run).not.toHaveBeenCalled();
});
