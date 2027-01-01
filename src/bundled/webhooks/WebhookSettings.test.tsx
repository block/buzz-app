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
import { afterEach, expect, it, vi } from "vitest";
import type { AuthenticatedRequest } from "../../features/federated-identity/service";
import {
  ATTEST_AGENT,
  agentKeys,
  REGISTER_AGENT,
  type SignInServer,
} from "./agent-keys";
import { abbreviatedPublicKey } from "../../shared/identity/public-key";
import { createTrigger } from "./create-trigger";
import type { GatewayIntegration } from "./gateway";
import { decodeCard, INTEGRATION_SOURCE_TAG } from "./message-data";
import {
  evaluatePreview,
  type PreviewInput,
  type PreviewResult,
} from "./preview";
import { recoverWebhookTests, webhookSettings } from "./WebhookSettings";

const VIEWER = "1".repeat(64);
const AGENT = "2".repeat(64);
const REGISTER = `/api/${REGISTER_AGENT}`;
const ATTEST = `/api/${ATTEST_AGENT}`;
const RELAY = "https://relay.example.org";
const URL_ = "https://relay.example.org/webhooks/integration";
const OTHER = "3".repeat(64);
const OTHER_OWNER = "4".repeat(64);
/** Stable like the session's profile snapshot; names the other owner. */
const knownProfiles = new Map([
  [OTHER_OWNER, { pubkey: OTHER_OWNER, name: "Rowan" }],
]);
/** Text a reader sees: decorative avatars' initials are aria-hidden. */
const shown = (element: Element | undefined) => {
  const copy = element?.cloneNode(true) as Element | undefined;
  for (const hidden of copy?.querySelectorAll('[aria-hidden="true"]') ?? [])
    hidden.remove();
  return copy?.textContent ?? "";
};
const UNLISTED = `${"6".repeat(8)}-0000-4000-8000-000000000000`;
const CREATED = `${"7".repeat(8)}-0000-4000-8000-000000000000`;
const REMOVED = "8".repeat(64);
const RETIRED = "9".repeat(64);
const SHARED = "a".repeat(64);

const READS = ["gateway", "sources", "archive", "owners"] as const;
type Read = (typeof READS)[number];
type Step = "ok" | "fail" | "hold";

type Profile = {
  pubkey: string;
  created_at: number;
  content: string;
  tags: string[][];
};
type Artifact = { id: string; content: string; tags: string[][] };

const profile = (pubkey: string, name: string, owner: string): Profile => ({
  pubkey,
  created_at: 1,
  content: JSON.stringify({ name, bot: true }),
  tags: [
    ["auth", owner, "", "f".repeat(128)],
    ["t", INTEGRATION_SOURCE_TAG],
  ],
});

const subscription = (
  channel: string,
  agent: string,
  filter: string,
): Artifact => ({
  id: channel.padEnd(64, "0"),
  content: JSON.stringify({ version: 1, filter }),
  tags: [
    ["d", channel],
    ["h", channel],
    ["type", "webhook.subscription"],
    ["p", agent],
  ],
});

const registration = (
  id: string,
  source_agent: string,
  provider = "pagerduty",
): GatewayIntegration => ({
  id,
  source_agent,
  provider,
  delivery_url: `https://relay.example.org/webhooks/${id}`,
});

const savedConfig = {
  delivery_mode: "caller_selects_channel",
  group_key_action: "update_message",
  channel_expr: "payload.channel",
  message_expr: "payload.title",
  message_data_expr: "payload.layout",
  group_key_expr: "payload.incident_id",
};
let hotkey = createTrigger();
const supported = {
  providers: [
    { id: "buildkite", secret_required_on_create: false },
    { id: "github", secret_required_on_create: true },
    { id: "launchdarkly", secret_required_on_create: true },
    { id: "pagerduty", secret_required_on_create: false },
    { id: "rootly", secret_required_on_create: false },
    { id: "internal", secret_required_on_create: false },
  ],
};
async function setup({
  status = "confirmed",
  gateway = true,
  advertised = true,
  listProviders = async () => supported,
  clipboard = false,
  profiles = [] as Profile[],
  registrations = [] as GatewayIntegration[],
  subscriptions = [] as Artifact[],
  archivedAgents = [] as string[],
  reads = {},
  origin = "wss://relay.example.org",
  creating = true,
  savesPolicy = true,
}: {
  status?: string;
  gateway?: boolean;
  advertised?: boolean;
  listProviders?: (relay: string) => Promise<Record<string, unknown>>;
  clipboard?: boolean;
  profiles?: Profile[];
  registrations?: GatewayIntegration[];
  subscriptions?: Artifact[];
  archivedAgents?: string[];
  reads?: Partial<Record<Read, Step[]>>;
  origin?: string;
  creating?: boolean;
  savesPolicy?: boolean | "fails" | "saves but fails";
} = {}) {
  const requests: AuthenticatedRequest[] = [];
  const addPolicies = new Map<string, string>();
  const replies: Record<string, object> = {
    [REGISTER]: { agent_pubkey: AGENT },
    [ATTEST]: { status: "ACTIVE" },
  };
  const identity = {
    request: vi.fn(async (request: AuthenticatedRequest) => {
      requests.push(request);
      const { agent_pubkey, channel_add_policy } = JSON.parse(
        request.body ?? "{}",
      );
      if (channel_add_policy && savesPolicy && savesPolicy !== "fails")
        addPolicies.set(agent_pubkey, channel_add_policy);
      if (channel_add_policy && typeof savesPolicy === "string")
        return { status: 500, headers: {}, body: "Relay didn't confirm it" };
      return {
        status: 200,
        headers: {},
        body: JSON.stringify(replies[request.path]),
      };
    }),
    forCommunity: () => ({
      recheck: async () => ({ authority: { apiBasePath: "/api/" } }),
      snapshot: () => ({ authority: { apiBasePath: "/api/" } }),
    }),
  };
  const auth = ["auth", VIEWER, "kind=0", "f".repeat(128)] as const;
  let operation: object | undefined;
  const memberAdministration = {
    available: true,
    refresh: vi.fn(async () => {}),
    snapshot: () => ({ status: "ready", authority: { roles: {} }, operation }),
    run: vi.fn(async (_channel: string, change: object) => {
      operation = { change, status };
    }),
  };
  const channels = [
    { id: "ops", name: "ops", channelType: "stream", members: [VIEWER] },
    { id: "alerts", name: "alerts", channelType: "stream", members: [VIEWER] },
    { id: "elsewhere", name: "elsewhere", channelType: "stream", members: [] },
    { id: "dm", name: "dm", channelType: "dm", members: [VIEWER] },
  ];
  const list = { status: "ready", channels };
  const looked = new Map([[UNLISTED, "incidents"]]);
  const referred = new Set<string>();
  const listListeners = new Set<() => void>();
  const outbox = {
    supports: (kind: number) => kind === 9000 || kind === 45010,
    ready: async () => {},
    send: vi.fn(() => "subscription"),
    snapshot: () => [],
    subscribe: () => () => {},
    dismiss: vi.fn(async () => {}),
  };
  const archived = new Set<string>(archivedAgents);
  const plan = Object.fromEntries(
    READS.map((read) => [read, [...(reads[read] ?? [])]]),
  ) as Record<Read, Step[]>;
  const held = Object.fromEntries(
    READS.map((read) => [read, [] as (() => void)[]]),
  ) as Record<Read, (() => void)[]>;
  const step = async (read: Read) => {
    const next = plan[read].shift() ?? "ok";
    if (next === "hold")
      await new Promise<void>((resolve) => held[read].push(resolve));
    return next !== "fail";
  };
  const profileListeners = new Set<() => void>();
  let known: ReadonlyMap<string, object> = knownProfiles;
  /** The profile directory learns a new name for `pubkey`. */
  const rename = (pubkey: string, name: string) =>
    act(async () => {
      known = new Map(known).set(pubkey, { pubkey, name });
      for (const listener of profileListeners) listener();
    });
  let ownersLoaded = false;
  const archiveListeners = new Set<() => void>();
  let archiveSnapshot: Record<string, unknown> = {
    status: "idle",
    archived: [],
  };
  const publishArchives = (next: Record<string, unknown>) => {
    archiveSnapshot = next;
    for (const listener of archiveListeners) listener();
  };
  const readArchives = async () => {
    const { error: _, ...known } = archiveSnapshot;
    publishArchives({ ...known, status: "loading" });
    publishArchives(
      (await step("archive"))
        ? { status: "ready", archived: [...archived], readAt: 1 }
        : { ...archiveSnapshot, status: "error", error: "Archive read failed" },
    );
  };
  const archives = {
    writable: true,
    snapshot: () => archiveSnapshot,
    subscribe: (listener: () => void) => {
      archiveListeners.add(listener);
      return () => archiveListeners.delete(listener);
    },
    ensure: vi.fn(readArchives),
    refresh: vi.fn(readArchives),
    state: (pubkey: string) =>
      archived.has(pubkey) ? "archived" : "not-archived",
    request: vi.fn(async (_action: string, pubkey: string) => {
      archived.add(pubkey);
    }),
  };
  const session = {
    lifetimeSignal: new AbortController().signal,
    viewer: VIEWER,
    outbox,
    archives,
    profiles: {
      snapshot: () => known,
      subscribe: (listener: () => void) => {
        profileListeners.add(listener);
        return () => profileListeners.delete(listener);
      },
      ensure: vi.fn(async (_agents: readonly string[]) => {
        if (!(await step("owners"))) throw new Error("Profile read failed");
        ownersLoaded = true;
        for (const listener of profileListeners) listener();
      }),
      owner: (pubkey: string) =>
        ownersLoaded
          ? profiles
              .find((entry) => entry.pubkey === pubkey)
              ?.tags.find((tag) => tag[0] === "auth")?.[1]
          : undefined,
    },
    channels: {
      list: () => list,
      subscribeList: (listener: () => void) => {
        listListeners.add(listener);
        return () => listListeners.delete(listener);
      },
      ensureList: () => {},
      describe: (id: string) => {
        const name =
          channels.find((channel) => channel.id === id)?.name ??
          (referred.has(id) ? looked.get(id) : undefined);
        return name ? { state: "found", name } : { state: "unknown" };
      },
      // A lookup names an open channel the viewer hasn't joined.
      refer: (id: string) => {
        if (!referred.has(id)) {
          referred.add(id);
          queueMicrotask(() => {
            for (const listener of listListeners) listener();
          });
        }
        return () => {};
      },
    },
    memberAdministration,
    readRemote: vi.fn(async ([filter]: Record<string, unknown>[]) => {
      const { kinds, artifact, authors } = must(filter);
      if ((kinds as number[])[0] === 10100)
        return (authors as string[]).flatMap((pubkey) => {
          const policy = addPolicies.get(pubkey);
          return policy
            ? [
                {
                  kind: 10100,
                  pubkey,
                  created_at: 1,
                  content: JSON.stringify({ channel_add_policy: policy }),
                },
              ]
            : [];
        });
      if ((kinds as number[])[0] !== 0)
        return artifact === "current" ? subscriptions : [];
      if (!(await step("sources"))) throw new Error("Source read failed");
      return [...profiles];
    }),
  };
  let snapshot = {
    status: "ready",
    generation: 1,
    scope: "s",
    origin,
    viewer: VIEWER,
    session,
  };
  const webhookGateway = {
    discover: vi.fn(async () => (advertised ? RELAY : null)),
    listProviders: vi.fn(listProviders),
    createIntegration: vi.fn(
      async (_relay: string, body: Record<string, unknown>) => {
        const created = registration(
          CREATED,
          String(body.source_agent),
          String(body.provider),
        );
        if (!registrations.some((entry) => entry.id === CREATED))
          registrations.push(created);
        return { id: CREATED, delivery_url: URL_ };
      },
    ),
    putIntegration: vi.fn(
      async (_relay: string, id: string, body: Record<string, unknown>) => ({
        id,
        ...savedConfig,
        ...body,
      }),
    ),
    putIntegrationSecret: vi.fn(
      async (_relay: string, id: string, _body: Record<string, unknown>) => {
        if (!registrations.some((entry) => entry.id === id))
          throw Object.assign(
            new Error("The webhook gateway rejected the request"),
            { status: 404, code: "not_found", current: null },
          );
        return { id, delivery_url: URL_ };
      },
    ),
    listIntegrations: vi.fn(async () => {
      if (!(await step("gateway"))) throw new Error("Gateway list failed");
      return { integrations: [...registrations], next: null };
    }),
    deleteIntegration: vi.fn(async (_relay: string, id: string) => {
      const index = registrations.findIndex((entry) => entry.id === id);
      if (index !== -1) registrations.splice(index, 1);
      return { deleted: true };
    }),
  };
  const host = {
    prepareRemoteAgentAuthorization: vi.fn(async () => auth),
    // Like the app's host, a new object on each read.
    get webhookGateway() {
      return gateway ? { ...webhookGateway } : undefined;
    },
    ...(clipboard && {
      writeClipboardText: vi.fn(async (_text: string) => {}),
    }),
  };
  hotkey = createTrigger();
  const relayListeners = new Set<() => void>();
  const rerender = (nextOrigin = snapshot.origin) =>
    act(async () => {
      snapshot = { ...snapshot, origin: nextOrigin };
      for (const listener of relayListeners) listener();
    });
  const Settings = webhookSettings({
    relay: {
      snapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        relayListeners.add(listener);
        return () => relayListeners.delete(listener);
      },
    },
    host,
    keys: agentKeys(identity as unknown as SignInServer),
    create: hotkey,
  } as unknown as Parameters<typeof webhookSettings>[0]);
  const { unmount } = render(<Settings />);
  await act(async () => {});
  if (creating) pressHotkey();
  const release = (read: Read) => act(async () => held[read].shift()?.());
  return {
    unmount,
    reopen: () => render(<Settings />),
    restart: () => {
      snapshot = {
        ...snapshot,
        generation: snapshot.generation + 1,
        session: { ...session, lifetimeSignal: new AbortController().signal },
      };
      return recoverWebhookTests({
        relay: { snapshot: () => snapshot, subscribe: () => () => {} },
        host,
      } as unknown as Parameters<typeof recoverWebhookTests>[0]);
    },
    requests,
    identity,
    host,
    memberAdministration,
    auth,
    outbox,
    webhookGateway,
    session,
    profiles,
    release,
    rename,
    rerender,
  };
}

const pressHotkey = () => act(() => hotkey.fire());
const listedRows = () =>
  within(integrations())
    .getAllByRole("button")
    .map(shown)
    .filter((name) => name !== "New integration");
const delivery = () =>
  screen.queryByText(/^Integration (created|registered)$/)?.textContent ?? "";
const ready = () => screen.findByRole("combobox", { name: "Provider" });
function must<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("missing");
  return value;
}
const combobox = (name: string) => screen.getByRole("combobox", { name });
const disabled = (control: HTMLElement) =>
  control.hasAttribute("disabled") ||
  control.getAttribute("aria-disabled") === "true" ||
  control.hasAttribute("data-disabled");
async function options(name: string) {
  const user = userEvent.setup();
  await user.click(combobox(name));
  const found = (await screen.findAllByRole("option")).map(
    (option) => option.textContent,
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
  return found;
}
async function choose(name: string, option: string) {
  const user = userEvent.setup();
  await user.click(combobox(name));
  await user.click(await screen.findByRole("option", { name: option }));
  await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
}
const nameField = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
const secretField = () =>
  screen.getByLabelText<HTMLInputElement>("Signing secret");
const create = () =>
  fireEvent.click(screen.getByRole("button", { name: "Create integration" }));
const routing = () => screen.getByRole("checkbox", { name: /webhook caller/ });
const toggleRouting = () => {
  if (!advanced().open)
    fireEvent.click(within(advanced()).getByText("Advanced"));
  fireEvent.click(routing());
};
const channelExpr = () =>
  screen.queryByRole("textbox", {
    name: "Channel expression",
  }) as HTMLTextAreaElement | null;

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("lists the supported providers and delivery modes and asks for a channel expression only when the provider selects the channel", async () => {
  await setup();
  await ready();
  expect(await options("Provider")).toEqual([
    "PagerDuty",
    "GitHub",
    "Buildkite",
    "Custom",
  ]);
  expect(await options("Updates")).toEqual([
    "Post a new message",
    "Reply in thread",
    "Update the original message",
  ]);
  expect(combobox("Updates").textContent).toBe("Update the original message");
  expect(screen.queryByText("Signing secret")).toBeNull();
  expect(
    screen.getByRole("radio", { name: "You" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(disabled(screen.getByRole("radio", { name: /^Group/ }))).toBe(true);
  expect(routing().getAttribute("aria-checked")).toBe("false");
  expect(channelExpr()).toBeNull();

  toggleRouting();
  expect(channelExpr()).toBeTruthy();
  toggleRouting();
  expect(channelExpr()).toBeNull();
});

it("keeps a typed name across provider changes and offers the preset group id", async () => {
  await setup();
  await ready();
  const name = nameField();
  expect(name.value).toBe("PagerDuty");
  await choose("Provider", "GitHub");
  expect(name.value).toBe("GitHub");
  fireEvent.change(name, { target: { value: "Deploys" } });
  await choose("Provider", "PagerDuty");
  expect(name.value).toBe("Deploys");

  const groupId = screen.getByRole("textbox", {
    name: "Group id expression",
  }) as HTMLTextAreaElement;
  expect(groupId.readOnly).toBe(false);
  expect(groupId.value).toBe("payload.event.data.id");
  await choose("Provider", "GitHub");
  expect(
    screen.queryByRole("textbox", { name: "Group id expression" }),
  ).toBeNull();
  await choose("Updates", "Reply in thread");
  expect(
    (
      screen.getByRole("textbox", {
        name: "Group id expression",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("");
});

it("needs a group id for grouped updates and sends the edited expression", async () => {
  const { webhookGateway } = await setup();
  await ready();
  const button = screen.getByRole("button", {
    name: "Create integration",
  }) as HTMLButtonElement;
  const groupId = screen.getByRole("textbox", { name: "Group id expression" });
  fireEvent.change(groupId, { target: { value: " " } });
  expect(button.disabled).toBe(true);
  fireEvent.change(groupId, {
    target: { value: "payload.event.data.incident_key" },
  });
  expect(button.disabled).toBe(false);
  create();

  await waitFor(() => expect(delivery()).toContain("Integration created"));
  expect(webhookGateway.createIntegration.mock.calls[0]?.[1]).toMatchObject({
    group_key_expr: "payload.event.data.incident_key",
    group_key_action: "update_message",
  });
});

it("pre-fills PagerDuty's card layout, clears it for a text-only preset and sends it", async () => {
  const { webhookGateway } = await setup();
  await ready();
  const messageData = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message data expression",
    }).value;
  const preset = messageData();
  expect(preset.trim()).not.toBe("");
  await choose("Provider", "GitHub");
  expect(messageData()).toBe("");
  await choose("Provider", "PagerDuty");
  expect(messageData()).toBe(preset);
  create();

  await waitFor(() => expect(delivery()).toContain("Integration created"));
  expect(webhookGateway.createIntegration.mock.calls[0]?.[1]).toMatchObject({
    message_data_expr: preset.trim(),
  });
});

function stubPreviewWorker() {
  // jsdom has no Web Workers. Run the same CEL evaluator on this thread.
  vi.stubGlobal(
    "Worker",
    class {
      onmessage?: (event: { data: PreviewResult }) => void;
      postMessage(input: PreviewInput) {
        this.onmessage?.({ data: evaluatePreview(input) });
      }
      terminate() {}
    },
  );
}

it("previews the draft card with local sample data and only sends the expression", async () => {
  stubPreviewWorker();
  const { webhookGateway } = await setup();
  await ready();
  fireEvent.click(within(advanced()).getByText("Advanced"));
  const preview = within(
    await screen.findByRole("region", { name: "Card preview" }),
  );
  expect(
    disabled(await preview.findByRole("button", { name: /Acknowledge/ })),
  ).toBe(true);
  expect(preview.queryByRole("link")).toBeNull();

  fireEvent.click(preview.getByRole("button", { name: "Edit sample payload" }));
  const sample = preview.getByRole<HTMLTextAreaElement>("textbox");
  const payload = JSON.parse(sample.value);
  payload.event.event_type = "incident.acknowledged";
  payload.event.data.title = "Sample only";
  fireEvent.change(sample, { target: { value: JSON.stringify(payload) } });
  await preview.findByText("Sample only");

  const expression = `{
    "schema": "card-layout",
    "version": "1",
    "payload": {"blocks": [{"type": "title", "text": event.type + " - " + payload.event.data.title}]}
  }`;
  fireEvent.change(screen.getByLabelText("Message data expression"), {
    target: { value: expression },
  });
  await preview.findByText("incident.acknowledged - Sample only");
  expect(webhookGateway.createIntegration).not.toHaveBeenCalled();
  create();
  await screen.findByText("Integration created");
  const body = webhookGateway.createIntegration.mock.calls[0]?.[1];
  expect(body?.message_data_expr).toBe(expression);
  expect(JSON.stringify(body)).not.toContain("Sample only");
});

it("registers a custom provider with the message preset and offers to save its secret afterward", async () => {
  const { webhookGateway } = await setup();
  await ready();
  await choose("Provider", "Custom");
  expect(screen.queryByText("Signing secret")).toBeNull();
  create();

  await screen.findByText("Integration created");
  const body = webhookGateway.createIntegration.mock.calls[0]?.[1];
  expect(body).toMatchObject({
    provider: "internal",
    message_expr: "payload.message",
    delivery_mode: "channel_subscriptions",
  });
  expect(body).not.toHaveProperty("secret");
  expect(screen.getByRole("button", { name: "Save secret" })).toBeTruthy();
  // A sender that doesn't sign its requests needs no secret.
  fireEvent.click(screen.getByRole("button", { name: "View integration" }));
  await detailPane();
  expect(localStorage.length).toBe(0);
});

it("sends a required secret with the first registration", async () => {
  const { webhookGateway } = await setup();
  await ready();
  await choose("Provider", "GitHub");
  expect(advanced().open).toBe(false);
  const button = screen.getByRole("button", {
    name: "Create integration",
  }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.change(secretField(), { target: { value: "chosen-secret" } });
  expect(button.disabled).toBe(false);
  create();

  await waitFor(() => expect(delivery()).toContain("Integration created"));
  expect(webhookGateway.createIntegration.mock.calls[0]?.[1]).toMatchObject({
    revision: 1,
    provider: "github",
    secret: "chosen-secret",
  });
  const expression = String(
    webhookGateway.createIntegration.mock.calls[0]?.[1].message_expr,
  );
  const preview = (sample: string) =>
    evaluatePreview({ provider: "github", expression, sample });
  expect(
    preview('{"repository":{"full_name":"org/app"},"action":"opened"}'),
  ).toEqual({ messageData: '"pull_request.opened · org/app"' });
  expect(preview("{}")).toEqual({ messageData: '"pull_request"' });
  expect(screen.queryByText("Signing secret")).toBeNull();
  expect(screen.queryByDisplayValue("chosen-secret")).toBeNull();
});

it("offers the legacy providers when an older gateway returns 404", async () => {
  await setup({
    listProviders: async () => {
      throw Object.assign(new Error("Missing route"), { status: 404 });
    },
  });
  await ready();
  expect(await options("Provider")).toEqual(["PagerDuty", "GitHub", "Custom"]);
});

it("ignores a late answer from another community and uses the active gateway's secret policy", async () => {
  let finish!: () => void;
  const { rerender, restart, requests, webhookGateway } = await setup({
    listProviders: async (relay) => {
      if (relay === RELAY)
        return new Promise((resolve) => {
          finish = () => resolve(supported);
        });
      return {
        providers: [{ id: "internal", secret_required_on_create: true }],
      };
    },
  });
  expect(
    screen.queryByRole("button", { name: "Create integration" }),
  ).toBeNull();
  // Another community is another connection, so its page starts over.
  restart();
  await rerender("wss://next.example.org");
  pressHotkey();
  await ready();
  await act(async () => finish());
  expect(webhookGateway.listProviders).toHaveBeenLastCalledWith(
    "https://next.example.org",
  );
  expect(await options("Provider")).toEqual(["Custom"]);
  expect(requests).toHaveLength(0);
  expect(
    disabled(screen.getByRole("button", { name: "Create integration" })),
  ).toBe(true);
  fireEvent.change(secretField(), { target: { value: "custom-token" } });
  create();
  // The registration carried the secret, so Connect doesn't ask for it again.
  await screen.findByRole("button", { name: "Continue to verification" });
  expect(screen.queryByLabelText("Signing secret")).toBeNull();
  expect(webhookGateway.createIntegration.mock.calls[0]?.[1]).toMatchObject({
    provider: "internal",
    secret: "custom-token",
  });
});

it.each([
  [
    "a service failure",
    async () => {
      throw Object.assign(new Error("Offline"), { status: 503 });
    },
  ],
  [
    "a malformed policy",
    async () => ({
      providers: [{ id: "github", secret_required_on_create: "false" }],
    }),
  ],
  ["an empty list", async () => ({ providers: [] })],
  [
    "an unknown provider",
    async () => ({
      providers: [{ id: "unknown", secret_required_on_create: false }],
    }),
  ],
] as const)(
  "announces %s and keeps the focused retry in place without starting registration",
  async (_, response) => {
    let finish!: () => void;
    const { requests, webhookGateway } = await setup({ creating: false });
    webhookGateway.listProviders
      .mockImplementationOnce(response)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(supported);
          }),
      );
    pressHotkey();
    const alert = await screen.findByRole("alert");
    const retry = within(alert).getByRole("button", {
      name: "Retry loading providers",
    });
    expect(
      screen.queryByRole("button", { name: "Create integration" }),
    ).toBeNull();
    expect(requests).toHaveLength(0);
    retry.focus();
    fireEvent.click(retry);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    await act(async () => finish());
    await ready();
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Create integration" }),
    );
    expect(await options("Provider")).toContain("Buildkite");
  },
);

it.each(["Provider", "Delivery"])(
  "reveals the required Buildkite channel when choosing %s first",
  async (first) => {
    await setup();
    await ready();
    expect(advanced().open).toBe(false);
    if (first === "Delivery") toggleRouting();
    await choose("Provider", "Buildkite");
    if (first === "Provider") toggleRouting();
    expect(advanced().open).toBe(true);
    fireEvent.change(must(channelExpr()), {
      target: { value: "payload.channel" },
    });
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Create integration",
      }).disabled,
    ).toBe(false);
  },
);

it("registers Buildkite with a card and text fallback before saving its webhook token", async () => {
  stubPreviewWorker();
  const { webhookGateway } = await setup();
  await ready();
  await choose("Provider", "GitHub");
  fireEvent.change(secretField(), { target: { value: "github-secret" } });
  await choose("Provider", "Buildkite");
  expect(screen.queryByLabelText("Signing secret")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Preview post" }));
  const preview = within(
    await screen.findByRole("region", { name: "Buildkite build" }),
  );
  expect(preview.getByText("Deploy checkout")).toBeTruthy();
  expect(preview.getByText("Failed")).toBeTruthy();
  expect(preview.queryByRole("link")).toBeNull();
  create();

  await screen.findByText("Integration created");
  expect(screen.getByText("build.finished")).toBeTruthy();
  const body = must(webhookGateway.createIntegration.mock.calls[0]?.[1]);
  expect(body).toMatchObject({
    provider: "buildkite",
    delivery_mode: "channel_subscriptions",
  });
  expect(body).not.toHaveProperty("secret");
  expect(body).not.toHaveProperty("group_key_action");
  fireEvent.change(secretField(), { target: { value: "buildkite-token" } });
  fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
  await screen.findByText("Secret saved. It can't be read back.");
  expect(screen.queryByLabelText("Signing secret")).toBeNull();
  expect(webhookGateway.putIntegrationSecret.mock.calls[0]?.[2]).toMatchObject({
    revision: 2,
    secret: "buildkite-token",
  });
  const render = (build: Record<string, unknown>) => {
    const sample = JSON.stringify({
      event: "build.finished",
      build,
      pipeline: { name: "Deploy" },
    });
    const evaluate = (expression: unknown) => {
      const result = evaluatePreview({
        expression: String(expression),
        provider: "buildkite",
        sample,
      });
      if ("error" in result) throw new Error(result.error);
      return result.messageData;
    };
    return {
      text: JSON.parse(evaluate(body.message_expr)),
      card: decodeCard(evaluate(body.message_data_expr))?.layout,
    };
  };
  const url = "https://buildkite.example.org/build/42";
  expect(
    render({ state: "passed", number: 42, branch: "main", web_url: url }),
  ).toMatchObject({
    text: `Build Deploy #42 passed on main\n${url}`,
    card: {
      settled: true,
      blocks: [
        {
          type: "header",
          text: "Buildkite",
          status: "Passed",
          reference: "#42",
        },
        { type: "title", text: "Deploy", url },
        { type: "fields", items: [{ label: "Branch", value: "main" }] },
      ],
    },
  });
  expect(render({ state: "passed", blocked: true })).toMatchObject({
    text: "Build Deploy blocked",
    card: {
      settled: false,
      blocks: [{ status: "Blocked" }, { text: "Deploy" }],
    },
  });
});

it("retries a sent registration with the same agent and operation, its formatting locked", async () => {
  const { requests, webhookGateway } = await setup();
  await ready();
  webhookGateway.createIntegration.mockRejectedValueOnce(
    Object.assign(
      new Error("The webhook gateway request could not be confirmed"),
      { status: null, code: null, current: null },
    ),
  );
  create();
  await screen.findByRole("alert");
  expect(disabled(routing())).toBe(true);
  expect(
    (
      screen.getByRole("textbox", {
        name: "Message expression",
      }) as HTMLTextAreaElement
    ).disabled,
  ).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(delivery()).toContain("Integration created"));
  expect(requests).toHaveLength(2);
  const [first, second] = webhookGateway.createIntegration.mock.calls.map(
    (call) => call[1],
  );
  expect(second).toBe(first);
  expect(webhookGateway.putIntegrationSecret).not.toHaveBeenCalled();
});

it("unlocks the formatting for a new operation after the gateway definitively rejects it", async () => {
  const { webhookGateway } = await setup();
  await ready();
  webhookGateway.createIntegration.mockRejectedValueOnce(
    Object.assign(new Error("The webhook gateway rejected the request"), {
      status: 400,
      code: "invalid_expression",
      current: null,
    }),
  );
  create();
  await screen.findByRole("alert");
  const message = screen.getByRole("textbox", {
    name: "Message expression",
  }) as HTMLTextAreaElement;
  expect(message.disabled).toBe(false);
  fireEvent.change(message, { target: { value: "payload.event.data.title" } });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(delivery()).toContain("Integration created"));
  const [first, second] = webhookGateway.createIntegration.mock.calls.map(
    (call) => must(call[1]),
  );
  expect(second?.message_expr).toBe("payload.event.data.title");
  expect(second?.operation_id).not.toBe(first?.operation_id);
  expect(second?.source_agent).toBe(first?.source_agent);
});

it("explains a gateway refusal by its error code", async () => {
  const { webhookGateway } = await setup();
  await ready();
  webhookGateway.createIntegration.mockRejectedValueOnce(
    Object.assign(new Error("The webhook gateway rejected the request"), {
      status: 403,
      code: "not_integration_owner",
      current: null,
    }),
  );
  create();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "You don't own this webhook's source agent.",
  );
});

it("stops creating once the page that started it is gone", async () => {
  const { identity, host, webhookGateway } = await setup();
  await ready();
  let registered!: () => void;
  const request = must(identity.request.getMockImplementation());
  identity.request.mockImplementationOnce(
    (input) =>
      new Promise((resolve) => {
        registered = () => resolve(request(input));
      }),
  );
  create();
  await waitFor(() => expect(identity.request).toHaveBeenCalledTimes(1));
  cleanup();
  await act(async () => registered());
  expect(host.prepareRemoteAgentAuthorization).not.toHaveBeenCalled();
  expect(webhookGateway.createIntegration).not.toHaveBeenCalled();
});

it("starts a fresh form for another webhook after one is created", async () => {
  const { webhookGateway } = await setup();
  await ready();
  const name = nameField;
  fireEvent.change(name(), { target: { value: "PagerDuty prod" } });
  create();
  await waitFor(() => expect(delivery()).toContain("Integration created"));
  expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
  pressHotkey();
  await ready();
  expect(screen.queryByText("Integration created")).toBeNull();
  expect(name().value).toBe("PagerDuty");
  expect(name().disabled).toBe(false);
  expect(
    (
      screen.getByRole("button", {
        name: "Create integration",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
  create();
  await waitFor(() =>
    expect(webhookGateway.createIntegration).toHaveBeenCalledTimes(2),
  );
});

it("retries a failed source-agent registration with the same idempotency key", async () => {
  const { requests, identity } = await setup();
  await ready();
  identity.request.mockImplementationOnce(async (input) => {
    requests.push(input);
    return { status: 503, headers: {}, body: "{}" };
  });
  create();
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(delivery()).toContain("Integration created"));
  const [failed, retried] = requests.filter((entry) => entry.path === REGISTER);
  expect(JSON.parse(failed?.body ?? "").idempotency_key).toMatch(
    /^[0-9a-f-]{36}$/,
  );
  expect(retried).toEqual(failed);
});

it("registers, attests, creates the webhook, then saves the secret", async () => {
  const { requests, host, memberAdministration, auth, outbox, webhookGateway } =
    await setup();
  await ready();
  create();

  await waitFor(() => expect(delivery()).toContain("Integration created"));
  expect(requests.map((request) => [request.path, request.relay])).toEqual([
    [REGISTER, "https://relay.example.org"],
    [ATTEST, "https://relay.example.org"],
  ]);
  expect(JSON.parse(requests[0]?.body ?? "")).toEqual({
    agent_name: "PagerDuty",
    agent_type: "AGENT_TYPE_FIRST_PARTY_WEBHOOK",
    idempotency_key: expect.stringMatching(/^[0-9a-f-]{36}$/),
  });
  expect(host.prepareRemoteAgentAuthorization).toHaveBeenCalledWith(
    AGENT,
    expect.any(AbortSignal),
  );
  expect(JSON.parse(requests[1]?.body ?? "")).toEqual({
    agent_pubkey: AGENT,
    owner_auth_tag_json: JSON.stringify(auth),
    community_url: "wss://relay.example.org",
  });

  const [relay, first] = must(webhookGateway.createIntegration.mock.calls[0]);
  expect(relay).toBe(RELAY);
  expect(first).toMatchObject({
    revision: 1,
    source_agent: AGENT,
    provider: "pagerduty",
    delivery_mode: "channel_subscriptions",
    group_key_expr: "payload.event.data.id",
    group_key_action: "update_message",
  });
  expect(first).not.toHaveProperty("secret");
  expect(first).not.toHaveProperty("channel_expr");
  expect(memberAdministration.run).not.toHaveBeenCalled();
  expect(outbox.send).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue(URL_)).toBeTruthy();

  const secret = secretField();
  expect(secret.type).toBe("password");
  webhookGateway.putIntegrationSecret.mockRejectedValueOnce(
    new Error("offline"),
  );
  fireEvent.change(secret, { target: { value: " from-pagerduty\n" } });
  fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
  await screen.findByText("offline");
  fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
  await screen.findByText("Secret saved. It can't be read back.");
  const [, sameId, second] = must(
    webhookGateway.putIntegrationSecret.mock.calls[0],
  );
  const [, , retried] = must(webhookGateway.putIntegrationSecret.mock.calls[1]);
  expect(sameId).toBe(CREATED);
  expect(second).toEqual({
    revision: 2,
    secret: "from-pagerduty",
    operation_id: expect.any(String),
  });
  expect(second.operation_id).not.toBe(first.operation_id);
  expect(retried).toBe(second);
  expect(screen.queryByDisplayValue("from-pagerduty")).toBeNull();
});

it("refuses to overwrite a secret changed elsewhere after registration", async () => {
  const { webhookGateway } = await setup();
  await ready();
  create();
  webhookGateway.putIntegrationSecret.mockRejectedValueOnce(stale(5));
  fireEvent.change(await screen.findByLabelText("Signing secret"), {
    target: { value: "rotated" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "This integration changed somewhere else after it was created. The secret wasn't saved, so that change isn't overwritten.",
  );
  expect(webhookGateway.putIntegrationSecret).toHaveBeenCalledTimes(1);
  expect(webhookGateway.putIntegrationSecret.mock.calls[0]?.[2]).toMatchObject({
    revision: 2,
    secret: "rotated",
  });
});

it.each(["payload.channel_id", "payload.channel"])(
  "registers provider-selected routing with %s",
  async (expression) => {
    const { memberAdministration, outbox, webhookGateway } = await setup();
    await ready();
    await choose("Provider", "Custom");
    toggleRouting();
    const button = screen.getByRole("button", {
      name: "Create integration",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    const field = must(channelExpr());
    expect(advanced().contains(field)).toBe(true);
    expect(field.value).toBe("payload.channel_id");
    if (expression !== field.value) {
      fireEvent.change(field, { target: { value: "" } });
      expect(button.disabled).toBe(true);
      fireEvent.change(field, { target: { value: `  ${expression}  ` } });
      expect(button.disabled).toBe(false);
    }
    create();

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        "Integration created",
      ),
    );
    expect(webhookGateway.createIntegration.mock.calls[0]?.[1]).toMatchObject({
      delivery_mode: "caller_selects_channel",
      channel_expr: expression,
    });
    expect(channelExpr()).toBeNull();
    expect(memberAdministration.run).not.toHaveBeenCalled();
    expect(outbox.send).not.toHaveBeenCalled();
  },
);

it("shows only a notice when the community advertises no webhook gateway or the host can't reach one", async () => {
  const { webhookGateway } = await setup({ advertised: false });
  expect(webhookGateway.discover).toHaveBeenCalledWith(
    "https://relay.example.org",
  );
  expect(screen.getByRole("status").textContent).toBe(
    "This community doesn't have a webhook gateway.",
  );
  expect(screen.queryByRole("navigation", { name: "Integrations" })).toBeNull();
  cleanup();
  await setup({ gateway: false });
  expect(screen.getByRole("status").textContent).toBe(
    "This community doesn't have a webhook gateway.",
  );
});

const integrations = () =>
  screen.getByRole("navigation", { name: "Integrations" });
const advanced = () => must(screen.getByText("Advanced").closest("details"));

it("lists gateway integrations and shows their webhook URLs and channels", async () => {
  const { host, session } = await setup({
    creating: false,
    clipboard: true,
    profiles: [
      profile(OTHER, "Deploys", VIEWER),
      profile(AGENT, "PagerDuty prod", VIEWER),
    ],
    registrations: [
      registration("pagerduty", AGENT),
      registration("deploys", OTHER, "github"),
    ],
    subscriptions: [
      subscription(UNLISTED, OTHER, 'payload.action == "opened"'),
      subscription("ops", OTHER, 'event.provider == "pagerduty"'),
      subscription("alerts", AGENT, "true"),
    ],
  });
  await within(integrations()).findByRole("heading", {
    name: "2 integrations",
  });
  const rows = within(integrations())
    .getAllByRole("button")
    .filter((row) => row.getAttribute("aria-label") !== "New integration");
  expect(rows.map(shown)).toEqual([
    "DeploysManaged by you",
    "PagerDuty prodManaged by you",
  ]);
  expect(must(rows[0]).getAttribute("aria-current")).toBe("true");
  expect(
    within(
      screen.getByRole("region", { name: "Integration detail" }),
    ).getByRole("heading", { level: 3 }).textContent,
  ).toBe("Deploys");
  expect(
    screen.queryByRole("region", { name: "Create integration" }),
  ).toBeNull();

  pressHotkey();
  expect(must(rows[0]).getAttribute("aria-current")).toBeNull();
  expect(
    screen.getByRole("region", { name: "Create integration" }),
  ).toBeTruthy();
  await ready();
  fireEvent.change(nameField(), { target: { value: "Typed" } });
  fireEvent.click(must(rows[0]));
  expect(must(rows[0]).getAttribute("aria-current")).toBe("true");
  expect(
    screen.queryByRole("region", { name: "Create integration" }),
  ).toBeNull();
  const detail = screen.getByRole("region", { name: "Integration detail" });
  expect(within(detail).getByRole("heading", { level: 3 }).textContent).toBe(
    "Deploys",
  );
  within(detail).getByText("Managed by you");

  const url = within(detail).getByRole<HTMLInputElement>("textbox", {
    name: "Webhook URL",
  });
  expect(url.readOnly).toBe(true);
  expect(url.value).toBe("https://relay.example.org/webhooks/deploys");
  fireEvent.click(
    within(detail).getByRole("button", { name: "Copy webhook URL" }),
  );
  await within(detail).findAllByText("Copied");
  expect(host.writeClipboardText).toHaveBeenCalledWith(url.value);
  const channels = await within(detail).findByRole("list");
  await waitFor(() =>
    expect(
      within(channels)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringMatching(/#incidents.*advanced/),
      expect.stringMatching(/#ops.*incident/),
    ]),
  );
  expect(session.readRemote).toHaveBeenCalledWith([
    {
      kinds: [45010],
      artifact: "current",
      "#type": ["webhook.subscription"],
      "#p": [OTHER],
      limit: 500,
    },
  ]);

  fireEvent.click(must(rows[1]));
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "Webhook URL" })
      .value,
  ).toBe("https://relay.example.org/webhooks/pagerduty");

  pressHotkey();
  expect(
    screen.queryByRole("region", { name: "Integration detail" }),
  ).toBeNull();
  expect(nameField().value).toBe("Typed");
});

it("says when an integration isn't subscribed in a channel the viewer can see", async () => {
  await setup({
    profiles: [profile(OTHER, "Deploys", VIEWER)],
    registrations: [registration("deploys", OTHER)],
  });
  fireEvent.click(
    await within(integrations()).findByRole("button", { name: /^Deploys/ }),
  );
  expect(
    await screen.findByText("It isn't subscribed in any channel you can see."),
  ).toBeTruthy();
});

it("tells apart same-provider integrations whose source profiles have no name", async () => {
  const missing = "b".repeat(64);
  const alsoMissing = "c".repeat(64);
  const nameless = "d".repeat(64);
  const unshown = "e".repeat(64);
  await setup({
    creating: false,
    profiles: [
      profile(nameless, " ", VIEWER),
      // The profile directory doesn't display a name with reordering controls.
      profile(unshown, "GitHub\u202e", VIEWER),
    ],
    registrations: [
      registration("one", missing, "github"),
      registration("two", alsoMissing, "github"),
      registration("three", nameless, "github"),
      registration("four", unshown, "github"),
    ],
  });
  await within(integrations()).findByRole("heading", {
    name: "4 integrations",
  });
  const keys = [missing, alsoMissing, nameless, unshown]
    .map((agent) => must(abbreviatedPublicKey(agent)))
    .sort((a, b) => a.localeCompare(b));
  expect(listedRows()).toEqual(keys.map((key) => `${key}Managed by you`));
  const detail = screen.getByRole("region", { name: "Integration detail" });
  within(detail).getByRole("heading", { name: must(keys[0]) });
});

it("keeps the expanded community list visible while refreshing after creation", async () => {
  const { profiles, release } = await setup({
    profiles: [profile(OTHER, "Deploys", OTHER_OWNER)],
    reads: { gateway: ["ok", "hold"] },
    creating: false,
  });
  const sidebar = within(integrations());
  const summary = await sidebar.findByText(/^Available/);
  fireEvent.click(summary);
  fireEvent.click(sidebar.getByRole("button", { name: /^Deploys/ }));
  fireEvent.click(sidebar.getByRole("button", { name: "New integration" }));
  profiles.push(profile(AGENT, "PagerDuty", VIEWER));
  await ready();
  create();
  await screen.findByText("Integration created");
  expect(must(sidebar.getByText(/^Available/).closest("details")).open).toBe(
    true,
  );
  expect(sidebar.getByRole("button", { name: /^Deploys/ })).toBeTruthy();
  await release("gateway");
  await sidebar.findByRole("button", { name: /^PagerDuty/ });
  expect(must(sidebar.getByText(/^Available/).closest("details")).open).toBe(
    true,
  );
});

it("adds a newly created webhook to the list", async () => {
  const { profiles } = await setup();
  await screen.findByRole("heading", {
    name: "0 integrations",
  });
  expect(
    screen.getByText("There are no integrations in this community yet."),
  ).toBeTruthy();
  profiles.push(profile(AGENT, "PagerDuty", VIEWER));
  await ready();
  create();
  await within(integrations()).findByRole("heading", { name: "1 integration" });
  expect(
    within(integrations()).getByRole("button", { name: /^PagerDuty/ }),
  ).toBeTruthy();
  expect(
    screen.getByRole("region", { name: "Create integration" }),
  ).toBeTruthy();
  expect(delivery()).toContain("Integration created");
});

it("archives the source agent, removes the gateway row and retains the relay profile", async () => {
  const { webhookGateway, profiles, session } = await setup({
    creating: false,
    profiles: [profile(AGENT, "PagerDuty prod", VIEWER)],
    registrations: [registration("pagerduty", AGENT)],
  });
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(webhookGateway.deleteIntegration).not.toHaveBeenCalled();
  expect(session.archives.state(AGENT)).toBe("not-archived");
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  session.archives.request.mockRejectedValueOnce(
    new Error("Archive unavailable"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete integration" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Archive unavailable",
  );
  expect(webhookGateway.deleteIntegration).not.toHaveBeenCalled();
  const deleteOnGateway = must(
    webhookGateway.deleteIntegration.getMockImplementation(),
  );
  webhookGateway.deleteIntegration.mockImplementationOnce(async (relay, id) => {
    await deleteOnGateway(relay, id);
    throw new Error("Gateway unavailable");
  });
  fireEvent.click(screen.getByRole("button", { name: "Delete integration" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Gateway unavailable",
  );
  expect(session.archives.state(AGENT)).toBe("archived");
  expect(
    screen.getByRole("alertdialog", { name: /PagerDuty prod/ }),
  ).toBeTruthy();
  webhookGateway.deleteIntegration.mockRejectedValueOnce(
    Object.assign(new Error("Not found"), { status: 404, code: "not_found" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete integration" }));
  await screen.findByRole("heading", {
    name: "0 integrations",
  });
  expect(
    within(integrations()).queryByRole("button", { name: /^PagerDuty prod/ }),
  ).toBeNull();
  expect(profiles).toHaveLength(1);
});

it("lists other people's integrations read-only after yours and hides deleted and archived ones", async () => {
  await setup({
    creating: false,
    profiles: [
      profile(AGENT, "PagerDuty prod", VIEWER),
      profile(OTHER, "Deploys", OTHER_OWNER),
      profile(SHARED, "Test - Alerts", VIEWER),
      profile(REMOVED, "Removed", VIEWER),
      profile(RETIRED, "Retired", OTHER_OWNER),
    ],
    registrations: [
      registration("pagerduty", AGENT),
      registration("test", SHARED),
    ],
    subscriptions: [
      subscription("ops", OTHER, 'event.provider == "pagerduty"'),
    ],
    archivedAgents: [RETIRED],
  });
  await within(integrations()).findByRole("heading", {
    name: "3 integrations",
  });
  const section = (name: RegExp) =>
    must(within(integrations()).getByText(name).closest("details"));
  const mine = section(/^Mine/);
  const available = section(/^Available/);
  expect(mine.open).toBe(true);
  expect(available.open).toBe(false);
  const current = within(mine).getByRole("button", { name: /PagerDuty prod/ });
  expect(current.getAttribute("aria-current")).toBe("true");
  within(mine).getByRole("button", { name: /Test - Alerts.*Managed by you/ });
  fireEvent.click(within(available).getByText(/^Available/));
  fireEvent.click(
    within(available).getByRole("button", { name: /Deploys.*Rowan/ }),
  );
  const detail = screen.getByRole("region", { name: "Integration detail" });
  within(detail).getByRole("heading", { name: "Deploys" });
  within(detail).getByText(/Rowan/);
  // In a narrow window the details open below the list.
  expect(document.activeElement).toBe(detail);
  expect(
    within(detail).queryByRole("textbox", { name: "Webhook URL" }),
  ).toBeNull();
  expect(within(detail).queryByRole("button", { name: "Delete" })).toBeNull();
  expect(
    within(detail).queryByRole("button", { name: "Reset secret" }),
  ).toBeNull();
  expect(
    within(detail).queryByRole("button", { name: "Edit expressions" }),
  ).toBeNull();
  const channels = await within(detail).findByRole("list");
  expect(
    within(channels)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([expect.stringMatching(/#ops.*incident/)]);
});

const READ_ERRORS: Record<Read, string> = {
  gateway: "Gateway list failed",
  sources: "Source read failed",
  archive: "Couldn't check which integrations are archived.",
  owners: "Couldn't check who owns these integrations.",
};
const COMPLETE = ["PagerDuty prodManaged by you", `DeploysOwned by Rowan`];

async function setupReads(reads: Partial<Record<Read, Step[]>>) {
  return setup({
    reads,
    profiles: [
      profile(AGENT, "PagerDuty prod", VIEWER),
      profile(OTHER, "Deploys", OTHER_OWNER),
      profile(REMOVED, "Removed", VIEWER),
      profile(RETIRED, "Retired", OTHER_OWNER),
    ],
    registrations: [registration("pagerduty", AGENT)],
    archivedAgents: [RETIRED],
  });
}

function expectIncomplete() {
  expect(within(integrations()).getByRole("heading").textContent).toBe(
    "Integrations",
  );
  expect(
    within(integrations()).queryByText(
      "There are no integrations in this community yet.",
    ),
  ).toBeNull();
  const rows = listedRows();
  expect(
    rows.filter((row) => /Deploys|Removed|Retired/.test(row ?? "")),
  ).toEqual([]);
}

async function retryAndComplete() {
  fireEvent.click(
    within(integrations()).getByRole("button", {
      name: "Retry loading integrations",
    }),
  );
  await within(integrations()).findByRole("heading", {
    name: "2 integrations",
  });
  expect(within(integrations()).queryByRole("alert")).toBeNull();
  expect(listedRows()).toEqual(COMPLETE);
}

const otherRead = (read: Read): Read =>
  read === "gateway" ? "sources" : "gateway";

it("lists the community once every read succeeds", async () => {
  await setupReads({});
  await within(integrations()).findByRole("heading", {
    name: "2 integrations",
  });
  expect(listedRows()).toEqual(COMPLETE);
});

it.each(READS)(
  "withholds the list when the %s read fails cold, and retries it",
  async (read) => {
    await setupReads({ [read]: ["fail"] });
    expect((await within(integrations()).findByRole("alert")).textContent).toBe(
      READ_ERRORS[read],
    );
    expectIncomplete();
    await retryAndComplete();
  },
);

it.each(READS)(
  "withholds the list when the %s reread fails after an earlier success",
  async (read) => {
    await setupReads({ [otherRead(read)]: ["fail"], [read]: ["ok", "fail"] });
    expect((await within(integrations()).findByRole("alert")).textContent).toBe(
      READ_ERRORS[otherRead(read)],
    );
    fireEvent.click(
      within(integrations()).getByRole("button", {
        name: "Retry loading integrations",
      }),
    );
    await waitFor(() =>
      expect(within(integrations()).getByRole("alert").textContent).toBe(
        READ_ERRORS[read],
      ),
    );
    expectIncomplete();
    await retryAndComplete();
  },
);

it.each(READS)(
  "withholds the list while the %s reread is in flight",
  async (read) => {
    const { release } = await setupReads({
      [otherRead(read)]: ["fail"],
      [read]: ["ok", "hold"],
    });
    expect((await within(integrations()).findByRole("alert")).textContent).toBe(
      READ_ERRORS[otherRead(read)],
    );
    fireEvent.click(
      within(integrations()).getByRole("button", {
        name: "Retry loading integrations",
      }),
    );
    await waitFor(() =>
      expect(within(integrations()).queryByRole("alert")).toBeNull(),
    );
    expect(
      within(integrations()).getByText("Loading integrations…"),
    ).toBeTruthy();
    expectIncomplete();
    await release(read);
    await within(integrations()).findByRole("heading", {
      name: "2 integrations",
    });
    expect(listedRows()).toEqual(COMPLETE);
  },
);

it("opens creation directly from the Integrations page", async () => {
  await setup({
    creating: false,
    profiles: [profile(OTHER, "Deploys", OTHER_OWNER)],
  });
  await within(integrations()).findByRole("heading", { name: "1 integration" });
  expect(
    screen.queryByRole("region", { name: "Create integration" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: /Create integration/ }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "New integration" }));
  expect(
    screen.getByRole("region", { name: "Create integration" }),
  ).toBeTruthy();
});

it("keeps a way back to the form after its shortcut opened it and a webhook is selected", async () => {
  await setup({
    creating: false,
    profiles: [profile(OTHER, "Deploys", OTHER_OWNER)],
  });
  await within(integrations()).findByRole("heading", { name: "1 integration" });
  pressHotkey();
  fireEvent.click(
    within(integrations()).getByRole("button", { name: /^Deploys/ }),
  );
  expect(
    screen.queryByRole("region", { name: "Create integration" }),
  ).toBeNull();
  const back = within(integrations()).getByRole("button", {
    name: "New integration",
  });
  expect(back.getAttribute("aria-current")).toBeNull();
  fireEvent.click(back);
  expect(
    screen.getByRole("region", { name: "Create integration" }),
  ).toBeTruthy();
  expect(back.getAttribute("aria-current")).toBe("true");
  fireEvent.click(
    within(integrations()).getByRole("button", { name: /^Deploys/ }),
  );
  pressHotkey();
  expect(
    screen.getByRole("region", { name: "Create integration" }),
  ).toBeTruthy();
});

it("copies the webhook URL where the host can write the clipboard", async () => {
  const { host } = await setup({ clipboard: true });
  await ready();
  create();
  fireEvent.click(
    await screen.findByRole("button", { name: "Copy webhook URL" }),
  );
  await screen.findAllByText("Copied");
  expect(
    (host as unknown as { writeClipboardText: ReturnType<typeof vi.fn> })
      .writeClipboardText,
  ).toHaveBeenCalledWith(URL_);
});

it("offers no copy button without a host clipboard and selects the URL on focus", async () => {
  await setup();
  await ready();
  create();
  const url = (await screen.findByRole("textbox", {
    name: "Webhook URL",
  })) as HTMLInputElement;
  expect(url.readOnly).toBe(true);
  expect(screen.queryByRole("button", { name: "Copy webhook URL" })).toBeNull();
  fireEvent.focus(url);
  expect([url.selectionStart, url.selectionEnd]).toEqual([0, URL_.length]);
});

it("keeps formatting collapsed when switching between presets", async () => {
  await setup();
  await ready();
  expect(advanced().open).toBe(false);
  expect(screen.getByText("Filled in from the PagerDuty preset.")).toBeTruthy();
  await choose("Provider", "GitHub");
  expect(advanced().open).toBe(false);
  expect(screen.getByText("Filled in from the GitHub preset.")).toBeTruthy();
});

const stale = (current: number) =>
  Object.assign(new Error("Stale revision"), {
    status: 409,
    code: "stale_revision",
    current,
  });
const detailPane = async () =>
  within(await screen.findByRole("region", { name: "Integration detail" }));

it("forgets unfinished setup when the integration is deleted", async () => {
  const { webhookGateway } = await setup();
  await ready();
  create();
  fireEvent.click(
    await screen.findByRole("button", { name: "Delete integration" }),
  );
  expect(Object.values(localStorage)).toEqual(["connect"]);
  fireEvent.click(screen.getByRole("button", { name: "Delete integration" }));
  await waitFor(() => expect(localStorage.length).toBe(0));
  // The next draft loads its providers when it opens, not when this one goes.
  expect(webhookGateway.listProviders).toHaveBeenCalledTimes(1);
  pressHotkey();
  await ready();
  expect(webhookGateway.listProviders).toHaveBeenCalledTimes(2);
});

const setupKey = JSON.stringify([
  "buzz.webhooks.setup",
  RELAY,
  VIEWER,
  CREATED,
]);
const savedSettings = { revision: 1, config: savedConfig };
async function expectConnectStep(asksForSecret: boolean) {
  await screen.findByRole("textbox", { name: "Webhook URL" });
  expect(!!screen.queryByLabelText("Signing secret")).toBe(asksForSecret);
  expect(
    !!screen.queryByRole("button", { name: "Continue to verification" }),
  ).toBe(!asksForSecret);
}

// Versions without discovery always store "connect", and still read it.
it.each([
  ["github", false],
  ["buildkite", true],
  ["pagerduty", true],
])(
  "resumes %s setup saved by a version without discovery",
  async (provider, asksForSecret) => {
    localStorage.setItem(setupKey, "connect");
    const { webhookGateway } = await setup({
      creating: false,
      registrations: [
        { ...registration(CREATED, AGENT, provider), settings: savedSettings },
      ],
    });
    await expectConnectStep(asksForSecret);
    expect(webhookGateway.listProviders).not.toHaveBeenCalled();
    if (asksForSecret) return;
    fireEvent.click(
      screen.getByRole("button", { name: "Continue to verification" }),
    );
    await screen.findByRole("heading", { name: "Check the first delivery" });
    expect(webhookGateway.putIntegrationSecret).not.toHaveBeenCalled();
  },
);

it.each([
  ["GitHub", true, "connect"],
  ["GitHub", false, "connect-secret"],
  ["Custom", true, "connect-signed"],
  ["Custom", false, "connect"],
])(
  "resumes %s setup by the policy it was created with (secret required: %s)",
  async (name, required, step) => {
    const registrations: GatewayIntegration[] = [];
    const { unmount, reopen, webhookGateway } = await setup({
      registrations,
      listProviders: async () => ({
        providers: [
          {
            id: name === "GitHub" ? "github" : "internal",
            secret_required_on_create: required,
          },
        ],
      }),
    });
    await ready();
    if (required)
      fireEvent.change(secretField(), { target: { value: "chosen-secret" } });
    create();
    await expectConnectStep(!required);
    expect(localStorage.getItem(setupKey)).toBe(step);
    registrations[0] = { ...must(registrations[0]), settings: savedSettings };
    unmount();
    reopen();
    await expectConnectStep(!required);
    expect(webhookGateway.listProviders).toHaveBeenCalledTimes(1);
  },
);

it("resumes Buildkite setup after reload and forgets it when finished", async () => {
  const registrations: GatewayIntegration[] = [];
  const { unmount, reopen, webhookGateway } = await setup({ registrations });
  await ready();
  await choose("Provider", "Buildkite");
  create();
  await screen.findByLabelText("Signing secret");
  registrations[0] = {
    ...must(registrations[0]),
    settings: {
      revision: 1,
      config: {
        ...savedConfig,
        delivery_mode: "channel_subscriptions",
        message_data_expr: null,
      },
    },
  };
  unmount();
  const second = reopen();
  await screen.findByRole("heading", { name: "Connect Buildkite" });
  fireEvent.change(secretField(), { target: { value: "private-token" } });
  fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
  await screen.findByRole("heading", { name: "Check the first delivery" });
  expect(Object.values(localStorage)).toEqual(["verify"]);
  second.unmount();
  const third = reopen();
  await screen.findByRole("heading", { name: "Check the first delivery" });
  fireEvent.click(screen.getByRole("button", { name: "View integration" }));
  await detailPane();
  third.unmount();
  reopen();
  await detailPane();
  expect(webhookGateway.createIntegration).toHaveBeenCalledTimes(1);
  expect(webhookGateway.putIntegrationSecret).toHaveBeenCalledTimes(1);
  expect(webhookGateway.listProviders).toHaveBeenCalledTimes(1);
  expect(localStorage.length).toBe(0);
});

it("finishes Buildkite setup after reopening the webhook", async () => {
  stubPreviewWorker();
  const expression = `{
    "schema": "card-layout", "version": "1",
    "payload": {"blocks": [{"type": "title", "text": event.type + " on " + payload.build.branch}]}
  }`;
  const { webhookGateway } = await setup({
    creating: false,
    registrations: [
      {
        ...registration(CREATED, AGENT, "buildkite"),
        settings: {
          revision: 1,
          config: { ...savedConfig, message_data_expr: expression },
        },
      },
    ],
  });
  const detail = await detailPane();
  fireEvent.click(detail.getByRole("button", { name: "Edit expressions" }));
  await detail.findByText("build.finished on main");
  fireEvent.click(detail.getByRole("button", { name: "Cancel" }));
  fireEvent.click(detail.getByRole("button", { name: "Reset secret" }));
  fireEvent.change(detail.getByLabelText(/New signing secret/), {
    target: { value: "buildkite-token" },
  });
  fireEvent.click(detail.getByRole("button", { name: "Save secret" }));
  await detail.findByText("Secret saved. It can't be read back.");
  expect(webhookGateway.putIntegrationSecret.mock.calls[0]?.[2]).toMatchObject({
    revision: 2,
    secret: "buildkite-token",
  });
  expect(webhookGateway.listProviders).not.toHaveBeenCalled();
});

it("resets an existing signing secret and retries an unconfirmed save with the same operation", async () => {
  const { webhookGateway } = await setup({
    creating: false,
    registrations: [registration(CREATED, AGENT, "github")],
  });
  webhookGateway.putIntegrationSecret
    .mockRejectedValueOnce(stale(4))
    .mockRejectedValueOnce(new Error("The gateway response was lost"));
  const detail = await detailPane();
  fireEvent.click(detail.getByRole("button", { name: "Reset secret" }));
  const secret = detail.getByLabelText<HTMLInputElement>(/New signing secret/);
  expect(secret.type).toBe("password");
  fireEvent.change(secret, { target: { value: " replacement-secret " } });
  fireEvent.click(detail.getByRole("button", { name: "Save secret" }));
  await detail.findByText("The gateway response was lost");
  fireEvent.click(detail.getByRole("button", { name: "Save secret" }));
  await detail.findByText("Secret saved. It can't be read back.");

  const [first, next, retry] = webhookGateway.putIntegrationSecret.mock.calls;
  expect(must(first)[2]).toMatchObject({
    revision: 2,
    secret: "replacement-secret",
  });
  expect(must(next)[2]).toMatchObject({
    revision: 5,
    secret: "replacement-secret",
  });
  expect(must(next)[2].operation_id).not.toBe(must(first)[2].operation_id);
  expect(must(retry)[2]).toBe(must(next)[2]);
  expect(detail.queryByDisplayValue("replacement-secret")).toBeNull();
  expect(webhookGateway.createIntegration).not.toHaveBeenCalled();
  expect(webhookGateway.deleteIntegration).not.toHaveBeenCalled();
});

it("replaces saved expressions and retries an unconfirmed save with the same body", async () => {
  const { webhookGateway } = await setup({
    creating: false,
    registrations: [
      {
        ...registration(CREATED, AGENT),
        settings: { revision: 4, config: savedConfig },
      },
    ],
  });
  webhookGateway.putIntegration.mockRejectedValueOnce(
    new Error("The gateway response was lost"),
  );
  const detail = await detailPane();
  fireEvent.click(detail.getByRole("button", { name: "Edit expressions" }));
  const field = (name: string) =>
    detail.getByLabelText<HTMLTextAreaElement>(name);
  expect(
    [
      "Channel expression",
      "Message expression",
      "Message data expression",
      "Group id expression",
    ].map((name) => field(name).value),
  ).toEqual([
    "payload.channel",
    "payload.title",
    "payload.layout",
    "payload.incident_id",
  ]);
  const save = () =>
    detail.getByRole<HTMLButtonElement>("button", { name: "Save expressions" });
  fireEvent.change(field("Channel expression"), { target: { value: "" } });
  expect(disabled(save())).toBe(true);
  fireEvent.change(field("Channel expression"), {
    target: { value: "payload.destination" },
  });
  fireEvent.change(field("Message expression"), {
    target: { value: "payload.summary" },
  });
  fireEvent.change(field("Message data expression"), { target: { value: "" } });
  fireEvent.click(save());
  await detail.findByText("The gateway response was lost");
  expect(field("Message expression").disabled).toBe(true);
  fireEvent.click(detail.getByRole("button", { name: "Retry save" }));
  await detail.findByText("Expressions saved.");

  const [first, retry] = webhookGateway.putIntegration.mock.calls;
  expect(first).toEqual([
    "https://relay.example.org",
    CREATED,
    {
      operation_id: expect.any(String),
      revision: 5,
      channel_expr: "payload.destination",
      message_expr: "payload.summary",
      message_data_expr: null,
      group_key_expr: "payload.incident_id",
    },
  ]);
  expect(must(retry)[2]).toBe(must(first)[2]);
  fireEvent.click(detail.getByRole("button", { name: "Edit expressions" }));
  expect(field("Message expression").value).toBe("payload.summary");
});

it("reloads expressions after a concurrent edit before allowing another save", async () => {
  const registrations: GatewayIntegration[] = [
    {
      ...registration(CREATED, AGENT),
      settings: { revision: 4, config: savedConfig },
    },
  ];
  const { webhookGateway } = await setup({ creating: false, registrations });
  webhookGateway.putIntegration.mockRejectedValueOnce(stale(5));
  const detail = await detailPane();
  fireEvent.click(detail.getByRole("button", { name: "Edit expressions" }));
  fireEvent.change(detail.getByLabelText("Message expression"), {
    target: { value: "payload.local" },
  });
  fireEvent.click(detail.getByRole("button", { name: "Save expressions" }));
  expect((await detail.findByRole("alert")).textContent).toContain(
    "Reload its settings",
  );
  registrations[0] = {
    ...must(registrations[0]),
    settings: {
      revision: 5,
      config: { ...savedConfig, message_expr: "payload.remote" },
    },
  };
  fireEvent.click(detail.getByRole("button", { name: "Reload settings" }));
  await waitFor(() =>
    expect(
      detail.getByLabelText<HTMLTextAreaElement>("Message expression").value,
    ).toBe("payload.remote"),
  );
  fireEvent.click(detail.getByRole("button", { name: "Save expressions" }));
  await detail.findByText("Expressions saved.");
  expect(webhookGateway.putIntegration.mock.calls[1]?.[2]).toMatchObject({
    revision: 6,
    message_expr: "payload.remote",
  });
});

it("asks for a fresh save after a concurrent secret update", async () => {
  const { webhookGateway } = await setup({
    creating: false,
    registrations: [registration(CREATED, AGENT)],
  });
  webhookGateway.putIntegrationSecret
    .mockRejectedValueOnce(stale(4))
    .mockRejectedValueOnce(stale(5));
  const detail = await detailPane();
  fireEvent.click(detail.getByRole("button", { name: "Reset secret" }));
  fireEvent.change(detail.getByLabelText(/New signing secret/), {
    target: { value: "new-secret" },
  });
  fireEvent.click(detail.getByRole("button", { name: "Save secret" }));
  expect((await detail.findByRole("alert")).textContent).toContain(
    "This integration changed elsewhere.",
  );
  expect(webhookGateway.putIntegrationSecret).toHaveBeenCalledTimes(2);

  fireEvent.click(detail.getByRole("button", { name: "Save secret" }));
  await detail.findByText("Secret saved. It can't be read back.");
  expect(webhookGateway.putIntegrationSecret.mock.calls[2]?.[2]).toMatchObject({
    revision: 6,
    secret: "new-secret",
  });
});

it("keeps typed expressions when the secret is reset while they are being edited", async () => {
  const { webhookGateway } = await setup({
    creating: false,
    registrations: [
      {
        ...registration(CREATED, AGENT, "github"),
        settings: { revision: 4, config: savedConfig },
      },
    ],
  });
  webhookGateway.putIntegrationSecret.mockImplementationOnce(
    async (_relay: string, id: string, body: Record<string, unknown>) => ({
      id,
      delivery_url: `https://relay.example.org/webhooks/${id}`,
      ...savedConfig,
      revision: body.revision,
    }),
  );
  const detail = await detailPane();
  fireEvent.click(detail.getByRole("button", { name: "Edit expressions" }));
  fireEvent.change(detail.getByLabelText("Message expression"), {
    target: { value: "payload.typed" },
  });
  fireEvent.click(detail.getByRole("button", { name: "Reset secret" }));
  fireEvent.change(detail.getByLabelText(/New signing secret/), {
    target: { value: "new-secret" },
  });
  fireEvent.click(detail.getByRole("button", { name: "Save secret" }));
  await detail.findByText("Secret saved. It can't be read back.");
  fireEvent.click(detail.getByRole("button", { name: "Save expressions" }));
  await detail.findByText("Expressions saved.");
  expect(webhookGateway.putIntegration.mock.calls[0]?.[2]).toMatchObject({
    revision: 6,
    message_expr: "payload.typed",
  });
});

it("keeps editing the integration opened by default when a rename reorders the list", async () => {
  const BETA = "b".repeat(64);
  const { rename, release } = await setup({
    creating: false,
    reads: { sources: ["hold"] },
    profiles: [profile(AGENT, "Alpha", VIEWER), profile(BETA, "Beta", VIEWER)],
    registrations: [AGENT, BETA].map((agent) => ({
      ...registration(agent.slice(0, 8), agent, "github"),
      settings: { revision: 1, config: savedConfig },
    })),
  });
  expect(
    screen.queryByRole("region", { name: "Integration detail" }),
  ).toBeNull();
  await release("sources");
  const detail = await detailPane();
  await detail.findByRole("heading", { name: "Alpha" });
  fireEvent.click(detail.getByRole("button", { name: "Edit expressions" }));
  fireEvent.change(detail.getByLabelText("Message expression"), {
    target: { value: "payload.typed" },
  });
  await rename(AGENT, "Zulu");
  expect(listedRows()).toEqual(["BetaManaged by you", "ZuluManaged by you"]);
  const after = await detailPane();
  expect(after.getByRole("heading", { name: "Zulu" })).toBeTruthy();
  expect(
    after.getByLabelText<HTMLTextAreaElement>("Message expression").value,
  ).toBe("payload.typed");
});

it("doesn't reload the list when the page renders again", async () => {
  const { webhookGateway, rerender } = await setup({
    creating: false,
    registrations: [registration(CREATED, AGENT)],
  });
  await detailPane();
  await rerender();
  await rerender();
  expect(webhookGateway.listIntegrations).toHaveBeenCalledTimes(1);
});

it("edits a new webhook's expressions after its secret was saved on the create form", async () => {
  const registrations: GatewayIntegration[] = [];
  const { webhookGateway, profiles } = await setup({ registrations });
  await ready();
  // Registering the source agent publishes its named profile.
  profiles.push(profile(AGENT, "PagerDuty", VIEWER));
  webhookGateway.createIntegration.mockImplementationOnce(async () => {
    registrations.push({
      ...registration(CREATED, AGENT),
      settings: { revision: 1, config: savedConfig },
    });
    return { id: CREATED, delivery_url: URL_ };
  });
  webhookGateway.putIntegrationSecret.mockImplementationOnce(
    async (_relay: string, id: string, body: Record<string, unknown>) => ({
      id,
      delivery_url: URL_,
      ...savedConfig,
      revision: body.revision,
    }),
  );
  create();
  fireEvent.change(await screen.findByLabelText("Signing secret"), {
    target: { value: "from-pagerduty" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
  await screen.findByText("Secret saved. It can't be read back.");
  fireEvent.click(screen.getByRole("button", { name: "View integration" }));
  const detail = await detailPane();
  fireEvent.click(detail.getByRole("button", { name: "Edit expressions" }));
  fireEvent.click(detail.getByRole("button", { name: "Save expressions" }));
  await detail.findByText("Expressions saved.");
  expect(webhookGateway.putIntegration.mock.calls[0]?.[2]).toMatchObject({
    revision: 3,
  });
});

it("describes a custom sender's setup without naming a product", async () => {
  await setup();
  await ready();
  await choose("Provider", "Custom");
  expect(screen.queryByText(/Custom shows/)).toBeNull();
  screen.getByText(/save the secret your sender signs its requests with/);
  create();
  await screen.findByText(/Send signed JSON requests/);
  screen.getByText("Paste the secret your sender signs its requests with.");
  expect(screen.queryByText(/In Custom/)).toBeNull();
});

it("starts a new webhook from the New integration row after one was created", async () => {
  const { profiles } = await setup();
  await ready();
  // Registering the source agent publishes its named profile.
  profiles.push(profile(AGENT, "PagerDuty", VIEWER));
  create();
  await screen.findByText("Integration created");
  fireEvent.click(
    await within(integrations()).findByRole("button", { name: /^PagerDuty/ }),
  );
  fireEvent.click(
    within(integrations()).getByRole("button", { name: "New integration" }),
  );
  await ready();
  expect(screen.queryByText("Integration created")).toBeNull();
  expect(disabled(nameField())).toBe(false);
});

it("keeps the first verified post and automatically removes only its test subscription and channel", async () => {
  const registrations: GatewayIntegration[] = [];
  const {
    session,
    outbox,
    memberAdministration,
    webhookGateway,
    unmount,
    reopen,
    restart,
  } = await setup({ registrations });
  const lifetime = new AbortController();
  Object.assign(session, { lifetimeSignal: lifetime.signal });
  const id = "99e68ce3-06e0-418c-942a-7e7f238f16c0";
  const room = {
    id,
    metadataPending: true,
    visibility: "public",
    ttlSeconds: 86400,
    name: "test",
    viewerRole: "owner",
    channelType: "stream",
    members: [VIEWER],
  };
  const createChannel = vi.fn(async ({ name }: { name: string }) => {
    room.name = name;
    return id;
  });
  const deleteChannel = vi
    .fn(async () => {})
    .mockRejectedValueOnce(new Error("Deletion unconfirmed"));
  const listeners = new Set<() => void>();
  const listListeners = new Set<() => void>();
  const post = { channelId: id, authorId: AGENT, content: "Build completed" };
  let view: { status: string; rows: object[] } = {
    status: "ready",
    rows: [
      { ...post, signerId: OTHER },
      { ...post, channelId: "other" },
      { ...post, delivery: "sending" },
    ],
  };
  Object.assign(session, {
    channelCreation: { available: true, create: createChannel },
    channelLifecycle: { available: true, run: deleteChannel },
  });
  let rooms = [room];
  Object.assign(session.channels, {
    list: () => ({ status: "ready", rosterAsOf: 1, channels: rooms }),
    subscribeList: (notify: () => void) => {
      listListeners.add(notify);
      return () => listListeners.delete(notify);
    },
    window: () => view,
    ensure: () => {},
    subscribeWindow: (_id: string, notify: () => void) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
  });
  const revisions: Artifact[] = [];
  Object.assign(session, {
    readRemote: async ([filter]: { artifact?: string }[]) =>
      filter?.artifact === "history" ? revisions : [],
  });
  Object.assign(outbox, {
    send: (event: Artifact) => {
      revisions.push({ ...event, id: String(revisions.length + 1) });
      return String(revisions.length);
    },
  });
  let operation: object | undefined;
  const roles: Record<string, string> = {};
  Object.assign(memberAdministration, {
    snapshot: () => ({ status: "ready", authority: { roles }, operation }),
    run: vi.fn(
      async (_id: string, change: { pubkey: string; role: string }) => {
        operation = { change, status: "confirmed" };
        roles[change.pubkey] = change.role;
      },
    ),
  });
  await ready();
  create();
  fireEvent.change(await screen.findByLabelText("Signing secret"), {
    target: { value: "example" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
  const click = async (name: string) =>
    fireEvent.click(await screen.findByRole("button", { name }));
  await screen.findByRole("region", { name: "Channel Setup" });
  await click("Create test channel");
  await screen.findByText("Subscribing to all events…");
  expect(screen.queryByRole("alert")).toBeNull();
  act(() => {
    room.metadataPending = false;
    for (const notify of listListeners) notify();
  });
  await screen.findByRole("alert");
  expect(createChannel).toHaveBeenCalledWith(
    expect.objectContaining({ visibility: "private", ttlSeconds: 86400 }),
  );
  expect(memberAdministration.run).not.toHaveBeenCalled();
  expect(revisions).toHaveLength(0);
  room.visibility = "private";
  await click("Retry setup");
  await screen.findByText(/Waiting for the first post/);
  expect(createChannel).toHaveBeenCalledTimes(1);
  expect(roles[AGENT]).toBe("member");
  expect(revisions[0]?.tags).toEqual(
    expect.arrayContaining([
      ["p", AGENT],
      ["h", id],
      ["op", "create"],
    ]),
  );
  expect(JSON.parse(must(revisions[0]).content)).toMatchObject({
    filter: "true",
  });
  expect(screen.queryByText(post.content)).toBeNull();
  registrations[0] = {
    ...must(registrations[0]),
    settings: {
      revision: 2,
      config: {
        ...savedConfig,
        delivery_mode: "channel_subscriptions",
        message_data_expr: null,
      },
    },
  };
  unmount();
  lifetime.abort();
  expect(listeners.size).toBe(0);
  const stopRecovery = restart();
  await waitFor(() => expect(listeners.size).toBe(1));
  const resumed = reopen();
  await screen.findByText(/Waiting for the first post/);
  expect(createChannel).toHaveBeenCalledTimes(1);
  expect(revisions).toHaveLength(1);
  act(() => {
    view = { ...view, rows: [post, { ...post, content: "Second post" }] };
    for (const notify of listeners) notify();
  });
  await screen.findByText(post.content);
  await screen.findByRole("heading", { name: /Delivery verified/ });
  expect(localStorage.length).toBe(1);
  await waitFor(() => expect(deleteChannel).toHaveBeenCalledTimes(1));
  expect(screen.queryByText("Second post")).toBeNull();
  expect(listeners.size).toBe(0);
  view = { ...view, rows: [] };
  resumed.unmount();
  stopRecovery();
  reopen();
  await screen.findByText("Deletion unconfirmed");
  await click("Retry cleanup");
  await screen.findByText(/deleted the test channel/);
  expect(localStorage.length).toBe(0);
  expect(screen.getByText(post.content)).toBeTruthy();
  expect(roles[AGENT]).toBe("remove");
  expect(revisions).toHaveLength(2);
  expect(revisions[1]?.tags).toContainEqual(["op", "delete"]);
  expect(deleteChannel).toHaveBeenCalledWith(
    "delete",
    id,
    expect.any(AbortSignal),
  );
  expect(webhookGateway.deleteIntegration).not.toHaveBeenCalled();
  await click("Delete");
  await screen.findByRole("alertdialog");
  await click("Cancel");
  expect(webhookGateway.deleteIntegration).not.toHaveBeenCalled();

  // A test channel that expired while Buzz was closed doesn't block another.
  await click("Test again");
  await screen.findByText(/Waiting for the first post/);
  expect(createChannel).toHaveBeenCalledTimes(2);
  cleanup();
  rooms = [];
  revisions.length = 0;
  const stopExpired = restart();
  reopen();
  await screen.findByText(/expired or was deleted/);
  expect(localStorage.length).toBe(0);
  rooms = [room];
  await click("Create test channel");
  await screen.findByText(/Waiting for the first post/);
  expect(createChannel).toHaveBeenCalledTimes(3);
  stopExpired();

  // Without settings the routing is unknown: keep a running test, offer no new
  // one. A saved test is forgotten once its integration is gone.
  cleanup();
  const { settings: _, ...unknown } = must(registrations[0]);
  registrations[0] = unknown;
  const stopUnknown = restart();
  reopen();
  await screen.findByRole("button", { name: "End test and delete channel" });
  stopUnknown();
  cleanup();
  registrations.length = 0;
  const stopDeleted = restart();
  await waitFor(() => expect(localStorage.length).toBe(0));
  stopDeleted();
  registrations.push(unknown);
  const stopFresh = restart();
  reopen();
  await detailPane();
  expect(
    screen.queryByRole("button", { name: "Create test channel" }),
  ).toBeNull();
  stopFresh();
});

it("deletes the registration without archiving a shared source", async () => {
  const shared = profile(SHARED, "Central service", OTHER_OWNER);
  shared.tags = shared.tags.filter(([tag]) => tag !== "auth");
  const { webhookGateway, session } = await setup({
    creating: false,
    profiles: [shared],
    registrations: [registration(CREATED, SHARED)],
  });
  const button = await screen.findByRole("button", { name: "Delete" });
  expect(listedRows()).toEqual(["Central serviceManaged by you"]);
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("button", { name: "Delete integration" }));
  await waitFor(() =>
    expect(webhookGateway.deleteIntegration).toHaveBeenCalledTimes(1),
  );
  expect(session.archives.request).not.toHaveBeenCalled();
});

const reuse = () => screen.findByRole("switch", { name: "List for reuse" });
const policiesSent = (requests: readonly AuthenticatedRequest[]) =>
  requests
    .filter((request) => request.path === ATTEST)
    .map((request) => JSON.parse(request.body ?? "").channel_add_policy);
const subscribing = {
  revision: 1,
  config: { ...savedConfig, delivery_mode: "channel_subscriptions" },
};

it.each([true, "saves but fails"] as const)(
  "shares a new integration only when asked, and never one whose caller picks the channel (%s)",
  async (savesPolicy) => {
    const { requests } = await setup({ savesPolicy });
    await ready();
    const share = () =>
      screen.queryByRole("checkbox", { name: /List for reuse/ });
    fireEvent.click(must(share()));
    toggleRouting();
    expect(share()).toBeNull();
    toggleRouting();
    create();
    await waitFor(() => expect(delivery()).toContain("Integration created"));
    expect(policiesSent(requests)).toEqual([undefined, "anyone"]);
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it.each([
  [false, /didn’t save it/],
  ["fails", /HTTP 500: Relay didn't confirm it/],
] as const)(
  "creates the integration but says so when sharing it wasn't saved (%s)",
  async (savesPolicy, reason) => {
    await setup({ savesPolicy });
    await ready();
    fireEvent.click(screen.getByRole("checkbox", { name: /List for reuse/ }));
    create();
    await waitFor(() => expect(delivery()).toContain("Integration created"));
    expect(screen.getByRole("alert").textContent).toMatch(reason);
  },
);

it.each([true, "saves but fails"] as const)(
  "lets the owner share an existing integration and stop sharing it (%s)",
  async (savesPolicy) => {
    const { requests } = await setup({
      savesPolicy,
      creating: false,
      profiles: [profile(AGENT, "PagerDuty prod", VIEWER)],
      registrations: [
        { ...registration("pagerduty", AGENT), settings: subscribing },
      ],
    });
    const control = await reuse();
    await waitFor(() => expect(disabled(control)).toBe(false));
    expect(control.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(control);
    await screen.findByText(/Everyone sees it/);
    await waitFor(() => expect(disabled(control)).toBe(false));
    expect(control.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(control);
    await screen.findByText(/only you can add it to more channels/);
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(policiesSent(requests)).toEqual(["anyone", "owner_only"]);
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it.each([
  [false, /didn’t save it/],
  ["fails", /HTTP 500: Relay didn't confirm it/],
] as const)(
  "doesn't claim an integration is shared when the sign-in server ignores or fails to save it (%s)",
  async (savesPolicy, reason) => {
    await setup({
      creating: false,
      savesPolicy,
      profiles: [profile(AGENT, "PagerDuty prod", VIEWER)],
      registrations: [
        { ...registration("pagerduty", AGENT), settings: subscribing },
      ],
    });
    const control = await reuse();
    await waitFor(() => expect(disabled(control)).toBe(false));
    fireEvent.click(control);
    expect((await screen.findByRole("alert")).textContent).toMatch(reason);
    expect(control.getAttribute("aria-checked")).toBe("false");
  },
);

it("doesn't offer sharing for someone else's sender or a caller-routed one", async () => {
  await setup({
    creating: false,
    profiles: [
      profile(AGENT, "Caller routed", VIEWER),
      profile(SHARED, "Shared sender", OTHER_OWNER),
    ],
    registrations: [
      {
        ...registration("caller", AGENT),
        settings: { revision: 1, config: savedConfig },
      },
      { ...registration("shared", SHARED), settings: subscribing },
    ],
  });
  for (const name of [/Caller routed/, /Shared sender/]) {
    fireEvent.click(
      await within(integrations()).findByRole("button", { name }),
    );
    const detail = screen.getByRole("region", { name: "Integration detail" });
    within(detail).getByRole("heading", { name });
    expect(within(detail).queryByRole("switch")).toBeNull();
  }
});
