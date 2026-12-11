import { Context } from "@deepseek-ai/cordis";
import {
  type EventTemplate,
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools";
import { afterEach, expect, it, vi } from "vitest";
import { uuidv5 } from "../agents/agent-config-artifacts";
import { PluginRuntime } from "../../plugins/runtime";
import type { PluginInfo } from "../../plugins/types";
import {
  type ArtifactSourceProof,
  type ArtifactSourceScope,
  type ArtifactSourceTransport,
  attachArtifactSourceTransport,
} from "./artifact-sources";
import { eventDto, type RelayEvent } from "./events";
import type {
  ArtifactSourceJournal,
  SavedSourceRevision,
} from "./artifact-source-journal";
import type { RelaySnapshot } from "./service";
import { createRelaySession } from "./session";

const channelId = "a0f22130-4518-4038-b6eb-ee73bcf88ec4";
const community = "40c3d127-6429-4581-8f3a-4a3ca8d5be0c";
const operation = "e006921c-37a1-487b-835d-8738534bdcf3";
const artifact = "c7aab658-1b5c-46de-8973-4a86d53bb144";
const resource = "b".repeat(64);
const worker = "d".repeat(64);
const type = "example.catalog.worker";
const viewerKey = generateSecretKey();
const relayKey = generateSecretKey();
const viewer = getPublicKey(viewerKey);
const relayAuthor = getPublicKey(relayKey);
const plugin = {
  manifest: { id: "example.catalog", name: "Service catalog", apiVersion: 1 },
  source: "external",
  revision: "first",
  previous: null,
  enabled: true,
  reloadable: true,
  error: null,
} satisfies PluginInfo;
const consumerPlugin = {
  ...plugin,
  manifest: { id: "example.dispatch", name: "Dispatch", apiVersion: 1 },
} satisfies PluginInfo;
const row = {
  resource,
  source: "  {opaque:é}  ",
  artifact,
  revision: "c".repeat(64),
  home: channelId,
  worker,
  channel: channelId,
  root: null,
  archived: true,
};
const input = { channelId, artifactType: type };
const checkMapping = { verifyRows: () => true };
const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(disposals.splice(0).map((dispose) => dispose()));
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

function simulatedTransport(): ArtifactSourceTransport {
  return {
    principal: { viewer, community, relayAuthor },
    limits: { rows: 100, rowBytes: 8_192, proofSeconds: 45 },
    journal: simulatedJournal(),
    async query() {
      return Response.json({ rows: [], coverage: "incomplete" });
    },
    async command() {
      throw new Error("Unexpected write");
    },
    async signRevision(event, binding) {
      return eventDto(
        finalizeEvent(
          {
            ...event,
            tags: [
              ...event.tags,
              ["ar-source", binding === "unbound" ? binding : "encrypted"],
            ],
          },
          viewerKey,
        ),
      );
    },
    async publishRevision() {
      throw new Error("Unexpected revision");
    },
    async readEvents() {
      return [];
    },
  };
}

function simulatedJournal(): ArtifactSourceJournal {
  const entries = new Map<string, SavedSourceRevision>();
  return {
    async save(scope, revision) {
      entries.set(`${scope}:${revision.coordinate.revision}`, revision);
      return revision.coordinate;
    },
    async read(scope, revision) {
      return entries.get(`${scope}:${revision}`);
    },
    async confirm() {},
  };
}

async function fixture(
  configure: (transport: ArtifactSourceTransport) => ArtifactSourceTransport,
) {
  const root = new Context();
  const connection = new AbortController();
  const session = createRelaySession(null);
  let snapshot: RelaySnapshot = {
    status: "ready",
    generation: 1,
    session: session.session,
    viewer,
    communityId: community,
  };
  const listeners = new Set<() => void>();
  root.provide("relay", {
    snapshot: () => snapshot,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    retry() {},
    tryAgain() {},
    disconnect() {},
    async clearCache() {},
  });
  const loaded = deferred<Context>();
  const consumerLoaded = deferred<Context>();
  const runtime = new PluginRuntime(root, async (info) => ({
    apply: (ctx) => {
      (info.manifest.id === plugin.manifest.id
        ? loaded
        : consumerLoaded
      ).resolve(ctx);
    },
  }));
  const transport = configure(simulatedTransport());
  attachArtifactSourceTransport(session.session, transport, connection.signal);
  disposals.push(async () => {
    connection.abort();
    await runtime.dispose();
    await root.fiber.dispose();
    session.dispose();
  });
  runtime.reconcile([plugin, consumerPlugin]);
  const ctx = await loaded.promise;
  const consumer = await consumerLoaded.promise;
  const handle = ctx.artifactSources?.open(input);
  if (!handle) throw new Error("Artifact source handle unavailable");
  return {
    ctx,
    consumer,
    handle,
    deselect() {
      snapshot = { ...snapshot, status: "disconnected", generation: 2 };
      for (const listener of listeners) listener();
    },
    disable: () => runtime.reconcile([]),
    disableConsumer: () => runtime.reconcile([plugin]),
  };
}

async function proofResponse({ wrongChannel = false, rows = [row] } = {}) {
  const scope = await uuidv5(
    channelId,
    `buzz.artifact-source.v1:${viewer}:${type}`,
  );
  const now = Math.floor(Date.now() / 1_000);
  const proof = finalizeEvent(
    {
      kind: 45012,
      tags: [],
      created_at: now,
      content: JSON.stringify({
        community,
        owner: viewer,
        channel: wrongChannel ? community : channelId,
        scope,
        generation: 58,
        started_at: now,
      }),
    },
    relayKey,
  );
  return { coverage: "complete", generation: 3, rows, proof };
}

async function inventoryProof(scope: Pick<ArtifactSourceScope, "inventory">) {
  const inventory = await scope.inventory(checkMapping);
  if (inventory.coverage !== "complete")
    throw new Error("Expected complete inventory");
  return inventory.proof;
}

it("binds authority to the plugin activation and the selected signed-in relay", async () => {
  const { ctx, handle, disable } = await fixture((transport) => transport);
  const spoofed = ctx.extend({
    pluginOwner: { id: "example.queue", revision: "second" },
  });
  expect(() =>
    spoofed.artifactSources?.open({
      channelId,
      artifactType: "example.queue.worker",
    }),
  ).toThrow("Artifact type must belong to this plugin");
  expect(await handle.inventory()).toEqual({
    coverage: "incomplete",
    rows: [],
    checkAccess: expect.any(Function),
  });
  disable();
  await expect(handle.inventory()).rejects.toMatchObject({
    name: "AbortError",
  });
});

it("binds a consumer to its live apply context and one source coordinate", async () => {
  const response = await proofResponse();
  const { ctx, consumer, disableConsumer } = await fixture((transport) => ({
    ...transport,
    query: async () => Response.json(response),
  }));
  const sources = ctx.artifactSources;
  const grant = { context: consumer, pluginId: consumerPlugin.manifest.id };
  const foreign = await fixture((transport) => transport);
  expect(
    sources?.openForConsumer({
      ...input,
      consumer: { ...grant, context: foreign.consumer },
    }),
  ).toBeUndefined();
  expect(
    sources?.openForConsumer({
      ...input,
      consumer: { ...grant, context: ctx },
    }),
  ).toBeUndefined();
  expect(
    sources?.openForConsumer({
      ...input,
      consumer: {
        ...grant,
        context: { pluginOwner: consumer.pluginOwner },
      },
    }),
  ).toBeUndefined();

  const scope = sources?.openForConsumer({ ...input, consumer: grant });
  const other = sources?.openForConsumer({
    ...input,
    channelId: community,
    consumer: grant,
  });
  if (!scope || !other) throw new Error("Consumer scope unavailable");
  expect(scope.isCurrent()).toBe(true);
  expect("prepareAdoption" in scope).toBe(false);
  const inventory = await scope.inventory(checkMapping);
  if (inventory.coverage !== "complete")
    throw new Error("Expected complete inventory");
  await expect(
    other.reserve({
      operation,
      resource,
      mode: "sweep",
      proof: inventory.proof,
    }),
  ).rejects.toThrow("fresh complete");

  disableConsumer();
  expect(scope.isCurrent()).toBe(false);
  expect(await inventory.checkAccess()).toBe(false);
  expect(
    sources?.openForConsumer({ ...input, consumer: grant }),
  ).toBeUndefined();
  await expect(scope.inventory()).rejects.toMatchObject({ name: "AbortError" });
});

it("passes opaque rows unchanged and withholds proof when the plugin cannot map a row", async () => {
  const response = await proofResponse();
  const { handle } = await fixture((transport) => ({
    ...transport,
    query: async () => Response.json(response),
  }));
  const verifyRows = vi.fn(() => false);
  expect(await handle.inventory({ verifyRows })).toEqual({
    coverage: "incomplete",
    rows: [row],
    checkAccess: expect.any(Function),
  });
  expect(verifyRows).toHaveBeenCalledWith([row], expect.any(AbortSignal));
  const available = await handle.inventory(checkMapping);
  expect(available).toMatchObject({ coverage: "complete", rows: [row] });
});

it("rejects a misplaced signed proof and malformed rows before invoking the mapper", async () => {
  const misplaced = await proofResponse({ wrongChannel: true });
  const malformed = await proofResponse({
    rows: [{ ...row, source: "é".repeat(513) }],
  });
  let response = misplaced;
  const { handle } = await fixture((transport) => ({
    ...transport,
    query: async () => Response.json(response),
  }));
  const verifyRows = vi.fn(() => true);
  await expect(handle.inventory({ verifyRows })).rejects.toThrow(
    "Invalid artifact source response",
  );
  response = malformed;
  await expect(handle.inventory({ verifyRows })).rejects.toThrow(
    "Invalid artifact source response",
  );
  expect(verifyRows).not.toHaveBeenCalled();
});

it("abandons an interrupted inventory when the selected relay changes", async () => {
  const started = deferred<void>();
  const { handle, deselect } = await fixture((transport) => ({
    ...transport,
    query: async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new TextEncoder().encode('{"rows":['));
            started.resolve();
            return new Promise(() => {});
          },
        }),
      ),
  }));
  const result = handle.inventory(checkMapping);
  await started.promise;
  deselect();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
});

it("retires a cut when a home, work route, or source becomes unreadable", async () => {
  const original = await proofResponse({ rows: [{ ...row, home: community }] });
  const inaccessible = [
    { rows: [], coverage: "incomplete", generation: original.generation },
    { ...original, rows: [{ ...row, channel: community, home: community }] },
    { rows: [], coverage: "incomplete" },
  ];
  let response: unknown = original;
  const command = vi.fn<ArtifactSourceTransport["command"]>();
  const { handle } = await fixture((transport) => ({
    ...transport,
    command,
    query: async () => Response.json(response),
  }));
  for (const changed of inaccessible) {
    const inventory = await handle.inventory(checkMapping);
    if (inventory.coverage !== "complete") throw new Error("Missing proof");
    expect(await inventory.checkAccess()).toBe(true);
    response = changed;
    await expect(
      handle.reserve({
        proof: inventory.proof,
        mode: "sweep",
        resource,
        operation,
      }),
    ).rejects.toThrow("inventory is unavailable");
    response = original;
    expect(await inventory.checkAccess()).toBe(false);
  }
  expect(command).not.toHaveBeenCalled();
});

it("replays an exact reservation after a lost reply and confirms release by ID", async () => {
  const response = await proofResponse();
  let held = false;
  const command = vi.fn<ArtifactSourceTransport["command"]>(
    async (_, write) => {
      if (write.action === "release") {
        held = false;
        return;
      }
      if (write.resource !== resource) throw new Error("conflict");
      if (held) return;
      held = true;
      throw new Error("Lost reply");
    },
  );
  const { handle } = await fixture((transport) => ({
    ...transport,
    command,
    query: async (filter) =>
      Response.json(
        filter.operation
          ? { operation: { held, mode: "sweep", admitted: false } }
          : response,
      ),
  }));
  const proof = await inventoryProof(handle);
  const reserve = { operation, resource, mode: "sweep" as const, proof };
  await expect(
    handle.reserve({ ...reserve, proof: {} as ArtifactSourceProof }),
  ).rejects.toThrow("fresh complete");
  expect(command).not.toHaveBeenCalled();
  await expect(handle.reserve(reserve)).rejects.toThrow("Lost reply");
  await expect(
    handle.reserve({ ...reserve, resource: "e".repeat(64) }),
  ).rejects.toThrow("conflict");
  expect(await handle.reserve(reserve)).toEqual({
    held: true,
    mode: "sweep",
    admitted: false,
  });
  expect(command.mock.calls[1]?.[1]).toMatchObject({ proof: response.proof });
  await handle.release({ operation, outcome: "confirmed" });
  expect(await handle.operation(operation)).toEqual({
    held: false,
    mode: "sweep",
    admitted: false,
  });
});

it("adopts only the exact legacy head while coverage is incomplete", async () => {
  const create: EventTemplate = {
    kind: 45010,
    created_at: 1_700_000_000,
    content: "{}",
    tags: [
      ["ar", "1"],
      ["h", channelId],
      ["d", artifact],
      ["type", type],
      ["op", "create"],
      ["title", "Worker"],
    ],
  };
  let head = eventDto(finalizeEvent(create, viewerKey));
  const event = {
    ...create,
    tags: [
      ...create.tags.filter(([key]) => key !== "op"),
      ["op", "update"],
      ["prev", head.id],
    ],
  };
  const { handle } = await fixture((transport) => ({
    ...transport,
    query: async () =>
      Response.json({
        rows: head.tags.some(([key]) => key === "ar-source")
          ? [{ ...row, revision: head.id }]
          : [],
        coverage: "incomplete",
        generation: 0,
      }),
    publishRevision: async (next) => {
      head = next;
    },
    readEvents: async () => [head],
  }));
  expect(await handle.inventory(checkMapping)).toEqual({
    coverage: "incomplete",
    rows: [],
    checkAccess: expect.any(Function),
  });
  const adoption = await handle.prepareAdoption({ event, binding: row });
  expect(await adoption.commit()).toBe(true);
  await expect(handle.prepareAdoption({ event, binding: row })).rejects.toThrow(
    "current legacy artifact head",
  );
  await expect(
    handle.reserve({
      operation,
      resource,
      mode: "sweep",
      proof: {} as ArtifactSourceProof,
    }),
  ).rejects.toThrow("fresh complete");
});

it("confirms an exact explicitly unbound revision by writer readback after a lost reply", async () => {
  let head: RelayEvent | undefined;
  const publishRevision = vi.fn(async (event: RelayEvent) => {
    head = event;
    throw new Error("Lost reply");
  });
  const { handle } = await fixture((transport) => ({
    ...transport,
    publishRevision,
    readEvents: async () => (head ? [head] : []),
  }));
  const event: EventTemplate = {
    kind: 45010,
    created_at: 1_700_000_000,
    content: "{}",
    tags: [
      ["ar", "1"],
      ["h", community],
      ["d", artifact],
      ["type", type],
      ["op", "create"],
      ["title", "Worker"],
    ],
  };
  const prepared = await handle.prepareUnboundRevision(event);
  expect(publishRevision).not.toHaveBeenCalled();
  expect(await prepared.commit()).toBe(true);
  expect(
    await handle.currentRevision({ ...prepared, revision: "a".repeat(64) }),
  ).toBe(false);
});

it("resumes the saved signed dispatch revision under a fresh authorized activation", async () => {
  const journal = simulatedJournal();
  let held = true;
  let complete = true;
  let head: RelayEvent | undefined;
  const sign = vi.fn(simulatedTransport().signRevision);
  const publish = vi.fn(async (signed: RelayEvent) => {
    head = signed;
    throw new Error("Reply lost");
  });
  const configure = (
    transport: ArtifactSourceTransport,
  ): ArtifactSourceTransport => ({
    ...transport,
    journal,
    signRevision: sign,
    publishRevision: publish,
    readEvents: async () => (head ? [head] : []),
    async query(filter) {
      if (filter.operation)
        return Response.json({
          operation: { held, admitted: !!head, mode: "dispatch" },
        });
      const rows = head ? [{ ...row, revision: head.id }] : [];
      return Response.json(
        complete
          ? await proofResponse({ rows })
          : { rows, coverage: "incomplete", generation: 3 },
      );
    },
  });
  const first = await fixture(configure);
  const open = ({ ctx, consumer }: typeof first) => {
    const scope = ctx.artifactSources?.openForConsumer({
      ...input,
      consumer: { context: consumer, pluginId: consumerPlugin.manifest.id },
    });
    if (!scope) throw new Error("Consumer scope unavailable");
    return scope;
  };
  const before = open(first);
  const event: EventTemplate = {
    kind: 45010,
    created_at: 1_700_000_000,
    content: "{}",
    tags: [
      ["ar", "1"],
      ["h", channelId],
      ["d", artifact],
      ["type", type],
      ["op", "create"],
      ["title", "Worker"],
    ],
  };
  const saved = await before.prepareRevision({
    event,
    binding: { ...row, archived: false, dispatch: operation },
    proof: await inventoryProof(before),
  });
  const { home, revision } = saved;
  const coordinate = { home, artifact, revision };
  first.disableConsumer();
  await expect(saved.commit()).rejects.toMatchObject({ name: "AbortError" });
  const restarted = await fixture(configure);
  const after = open(restarted);
  expect(await restarted.handle.resumeRevision(coordinate)).toBe(false);
  held = false;
  expect(await after.resumeRevision(coordinate)).toBe(false);
  expect(publish).not.toHaveBeenCalled();
  held = true;
  expect(await after.resumeRevision(coordinate)).toBe(true);
  expect(await after.resumeRevision(coordinate)).toBe(true);
  expect(sign).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: revision }),
    expect.any(AbortSignal),
  );
  complete = false;
  expect(await after.currentRevision(coordinate)).toBe(true);
  expect(await after.resumeRevision(coordinate)).toBe(false);
  complete = true;
  held = false;
  expect(await after.resumeRevision(coordinate)).toBe(false);
});
