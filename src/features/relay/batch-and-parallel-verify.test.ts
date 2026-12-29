import { afterEach, describe, expect, it, vi } from "vitest";
import { type Channel, invoke } from "@tauri-apps/api/core";
import { schnorr } from "@noble/curves/secp256k1.js";
import { getEventHash } from "nostr-tools";
import { subscribeBrokerTraffic } from "./broker-live";
import {
  createEventVerifier,
  eventPayloadBytes,
  type FullEventVerifier,
} from "./events";
import { subscribeRelayTraffic } from "./live";
import { NativeSocket } from "./native-socket";
import { createRelayReader, RELAY_READ_TIMEOUT_MS } from "./reader";
import { connectSignedTransport } from "./transport";
import * as yielding from "./yield";
import {
  hostSigner,
  keypair,
  message,
  signed,
  unsigned,
  verifyTestSignatures,
} from "./testing";

vi.mock("@tauri-apps/api/core", () => {
  class MockChannel<T> {
    onmessage: ((message: T) => void) | null;
    constructor(onmessage?: (message: T) => void) {
      this.onmessage = onmessage ?? null;
    }
  }
  return {
    Channel: MockChannel,
    invoke: vi.fn(),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(invoke).mockReset();
});

type MockLiveSocket = {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
};

function createMockLiveSocket(onFrame?: (frame: unknown[]) => void) {
  let socket: MockLiveSocket | undefined;
  const sent: unknown[][] = [];
  const connect = () => {
    socket = {
      readyState: 1,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send: vi.fn((raw: string) => {
        const frame = JSON.parse(raw) as unknown[];
        sent.push(frame);
        onFrame?.(frame);
      }),
      close: vi.fn(),
    };
    queueMicrotask(() => socket?.onopen?.());
    return socket as never;
  };
  const deliver = (frame: unknown[]) => {
    socket?.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(frame) }),
    );
  };
  const authenticate = async (challenge: string) => {
    await vi.waitFor(() => expect(socket).toBeDefined());
    deliver(["AUTH", challenge]);
    await vi.waitFor(() =>
      expect(sent.some((frame) => frame[0] === "AUTH")).toBe(true),
    );
    const authFrame = sent.find((frame) => frame[0] === "AUTH");
    const authId = (authFrame?.[1] as { id: string } | undefined)?.id ?? "";
    deliver(["OK", authId, true, ""]);
  };
  return { connect, deliver, authenticate, sent };
}

function basicStreamResponse(
  stream: ReadableStream<Uint8Array>,
  headers: Record<string, string>,
): Response {
  const response = new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      ...headers,
    },
  });
  Object.defineProperty(response, "type", { value: "basic" });
  return response;
}

function forgedEvent(channelId: string, content: string, createdAt: number) {
  const draft = {
    pubkey: "a".repeat(64),
    created_at: createdAt,
    kind: 9,
    tags: [["h", channelId]],
    content,
  };
  return {
    ...draft,
    id: getEventHash(draft),
    sig: "0".repeat(128),
  };
}

describe("NativeSocket text-batch delivery", () => {
  it("delivers text-batch frames in FIFO order and stops if closed mid-batch", async () => {
    let channel: Channel<unknown> | undefined;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "relay_socket_connect") {
        channel = (args as { onEvent: Channel<unknown> }).onEvent;
        return "native";
      }
      return undefined;
    });

    const socket = new NativeSocket("wss://relay.example.com");
    const received: string[] = [];
    socket.onmessage = (event) => {
      received.push(String(event.data));
      if (received.length === 2) socket.close();
    };

    await vi.waitFor(() => expect(channel).toBeDefined());
    channel?.onmessage?.({
      type: "text-batch",
      frames: ["frame-1", "frame-2", "frame-3"],
    });
    expect(received).toEqual(["frame-1", "frame-2"]);
  });
});

describe("EventVerifier full-event offload and broker attestation", () => {
  it("offloads SHA-256 and BIP-340 on misses and still rejects tampered content on cache hits", async () => {
    const author = keypair();
    const event = message(author, "general", "hello", 1_700_000_000);
    const verifyEvents: FullEventVerifier = async (events) =>
      events.map(
        (item) =>
          getEventHash(item) === item.id &&
          schnorr.verify(
            Uint8Array.from(Buffer.from(item.sig, "hex")),
            Uint8Array.from(Buffer.from(item.id, "hex")),
            Uint8Array.from(Buffer.from(item.pubkey, "hex")),
          ),
      );
    const verifier = createEventVerifier(
      verifyTestSignatures,
      64,
      verifyEvents,
    );

    const [first] = await verifier.settle([verifier.prepare(event)]);
    expect(first?.id).toBe(event.id);

    const [cached] = await verifier.settle([verifier.prepare(event)]);
    expect(cached?.id).toBe(event.id);

    const tampered = { ...event, content: "tampered" };
    const [rejected] = await verifier.settle([verifier.prepare(tampered)]);
    expect(rejected).toBeUndefined();
  });

  it("isolates lone UTF-16 surrogates from full-event IPC so one malformed event cannot fail a batch", async () => {
    const author = keypair();
    const validEvent = message(author, "general", "clean 🎉", 1_700_000_000);
    const validSurrogate = message(
      author,
      "general",
      "pair-\ud800-tail",
      1_700_000_001,
    );
    const badSurrogate = {
      ...validEvent,
      id: "1".repeat(64),
      content: "lone-\ud800",
    };
    const badTagSurrogate = {
      ...validEvent,
      id: "2".repeat(64),
      tags: [
        ["h", "general"],
        ["t", "lone-\udc00"],
      ],
    };
    const hasLoneSurrogate = (value: string) => {
      for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdfff) {
          if (code > 0xdbff || i + 1 >= value.length) return true;
          const next = value.charCodeAt(i + 1);
          if (next < 0xdc00 || next > 0xdfff) return true;
          i++;
        }
      }
      return false;
    };
    const verifyEvents: FullEventVerifier = async (events) => {
      for (const item of events) {
        if (
          hasLoneSurrogate(item.content) ||
          item.tags.some((tag) => tag.some(hasLoneSurrogate))
        ) {
          throw new Error("invalid args: lone leading surrogate in hex escape");
        }
      }
      return events.map((item) => getEventHash(item) === item.id);
    };
    const verifier = createEventVerifier(
      verifyTestSignatures,
      64,
      verifyEvents,
    );

    const results = await verifier.settle([
      verifier.prepare(validEvent),
      verifier.prepare(badSurrogate),
      verifier.prepare(validSurrogate),
      verifier.prepare(badTagSurrogate),
    ]);
    expect(results.map((item) => item?.id)).toEqual([
      validEvent.id,
      undefined,
      validSurrogate.id,
      undefined,
    ]);
  });

  it("admitVerified rejects tampered event IDs and never populates the proof cache", async () => {
    const author = keypair();
    const valid = message(author, "general", "clean", 1_700_000_000);
    const tampered = { ...valid, content: "forged" };
    const forged = forgedEvent("general", "zero-sig", 1_700_000_001);
    const verifier = createEventVerifier(verifyTestSignatures, 64);

    const results = verifier.admitVerified([verifier.prepare(valid)]);
    expect(results[0]?.id).toBe(valid.id);
    expect(() => verifier.prepare(tampered)).toThrow(
      "Relay supplied a malformed or invalidly signed event",
    );

    const admittedForged = verifier.admitVerified([verifier.prepare(forged)]);
    expect(admittedForged[0]?.id).toBe(forged.id);
    const [rechecked] = await verifier.settle([verifier.prepare(forged)]);
    expect(rechecked).toBeUndefined();

    const offloaded = createEventVerifier(
      verifyTestSignatures,
      64,
      async (items) =>
        items.map(
          (item) =>
            getEventHash(item) === item.id &&
            schnorr.verify(
              Uint8Array.from(Buffer.from(item.sig, "hex")),
              Uint8Array.from(Buffer.from(item.id, "hex")),
              Uint8Array.from(Buffer.from(item.pubkey, "hex")),
            ),
        ),
    );
    expect(offloaded.admitVerified([offloaded.prepare(valid)])[0]?.id).toBe(
      valid.id,
    );
    expect(() =>
      offloaded.admitVerified([offloaded.prepare(tampered)]),
    ).toThrow("Relay supplied a malformed or invalidly signed event");

    offloaded.admitVerified([offloaded.prepare(forged)]);
    const [offloadedRechecked] = await offloaded.settle([
      offloaded.prepare(forged),
    ]);
    expect(offloadedRechecked).toBeUndefined();
  });

  it("paces proof-cache hit rehashing by elapsed time and honors abort signals", async () => {
    const author = keypair();
    const batch = Array.from({ length: 200 }, (_, index) =>
      message(author, "general", `cached-${index}`, 1_700_000_000 + index),
    );
    const verifyEvents: FullEventVerifier = async (items) =>
      items.map((item) => getEventHash(item) === item.id);
    const verifier = createEventVerifier(
      verifyTestSignatures,
      512,
      verifyEvents,
    );

    const seeded = await verifier.settle(
      batch.map((item) => verifier.prepare(item)),
    );
    expect(seeded.every((item) => item !== undefined)).toBe(true);

    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => {
      clock += 0.25;
      return clock;
    });
    try {
      const order: string[] = [];
      const preparedWithTampered = batch.map((item, index) =>
        verifier.prepare(
          index === 150 ? { ...item, content: "tampered-hit" } : item,
        ),
      );
      const settledPromise = verifier
        .settle(preparedWithTampered)
        .then((res) => {
          order.push("settled");
          return res;
        });
      const interleavedPromise = yielding.yieldToHost().then(() => {
        order.push("interleaved");
      });
      const [settled] = await Promise.all([settledPromise, interleavedPromise]);
      expect(order).toEqual(["interleaved", "settled"]);
      expect(settled[0]?.id).toBe(batch[0]?.id);
      expect(settled[150]).toBeUndefined();
      expect(settled[199]?.id).toBe(batch[199]?.id);

      const controller = new AbortController();
      const abortable = verifier.settle(
        batch.map((item) => verifier.prepare(item)),
        controller.signal,
      );
      const abortTask = yielding.yieldToHost().then(() => controller.abort());
      await expect(abortable).rejects.toThrow(/abort/i);
      await abortTask;
    } finally {
      now.mockRestore();
    }
  });

  it("finishes a warm 4,096-event offloaded re-read within the read deadline on a busy page", async () => {
    const author = keypair();
    const events = Array.from({ length: 4096 }, (_, index) =>
      unsigned(author, { kind: 7, content: `${index}`, tags: [] }),
    );
    const transport = await connectSignedTransport(
      {
        ...hostSigner(
          author,
          async () => Response.json(events),
          async (claims) => claims.map(() => true),
        ),
        verifyEvents: async (items) => items.map(() => true),
      },
      "https://warm-busy-page.test",
      "relay",
    );
    const { reader, dispose } = createRelayReader(transport);
    try {
      expect(await reader.read([{ kinds: [7], limit: 500 }])).toHaveLength(
        4096,
      );

      vi.useFakeTimers();
      let clock = 0;
      const now = vi.spyOn(performance, "now").mockImplementation(() => {
        // ~28 ms total across 4,096 events, matching real desktop warm hashing.
        clock += 0.007;
        return clock;
      });
      const turn = vi
        .spyOn(yielding, "yieldToHost")
        .mockImplementation(
          () => new Promise<void>((resolve) => setTimeout(resolve, 160)),
        );
      try {
        const [found] = await Promise.all([
          reader.read([{ kinds: [7], limit: 500 }]),
          vi.advanceTimersByTimeAsync(RELAY_READ_TIMEOUT_MS),
        ]);
        expect(found).toHaveLength(4096);
        expect(turn.mock.calls.length).toBeGreaterThanOrEqual(1);
        expect(turn.mock.calls.length).toBeLessThanOrEqual(10);
      } finally {
        turn.mockRestore();
        now.mockRestore();
        vi.useRealTimers();
      }
    } finally {
      dispose();
    }
  });

  it("counts UTF-8 event payload bytes identically to TextEncoder across ASCII, emoji, and lone surrogates", () => {
    const encoder = new TextEncoder();
    const samples = [
      "plain ascii",
      "café naïve",
      "日本語と한국어",
      "emoji 🚀🎉👩🏽‍💻",
      "lone-\ud800-and-\udc00-and-\ud800",
    ];
    for (const content of samples) {
      const item = {
        id: "a".repeat(64),
        pubkey: "b".repeat(64),
        sig: "c".repeat(128),
        content,
        tags: [
          ["h", "general"],
          ["t", content],
        ],
      };
      const expected =
        item.id.length +
        item.pubkey.length +
        item.sig.length +
        encoder.encode(item.content).byteLength +
        item.tags
          .flat()
          .reduce((sum, entry) => sum + encoder.encode(entry).byteLength, 0);
      expect(eventPayloadBytes(item)).toBe(expected);
    }
  });
});

describe("live.ts delivery coalescing", () => {
  it("coalesces consecutive chat and aux events on the same channel while flushing before EOSE", async () => {
    const viewer = keypair();
    const author = keypair();
    const mock = createMockLiveSocket();
    const receivedBatches: Array<{ ids: string[]; phase: string }> = [];
    const verifyEvents: FullEventVerifier = async (items) =>
      items.map((item) => getEventHash(item) === item.id);
    const subscription = subscribeRelayTraffic(
      "wss://relay.example.com",
      async (template) => signed(viewer, template),
      viewer.pubkey,
      {
        state: () => {},
        receive: (events, provenance) => {
          receivedBatches.push({
            ids: events.map((event) => event.id),
            phase: provenance?.phase ?? "",
          });
        },
        established: () => {},
        denied: () => {},
      },
      verifyTestSignatures,
      mock.connect,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      verifyEvents,
    );

    try {
      subscription.update(["general"], ["general"]);
      await mock.authenticate("challenge-1");
      await vi.waitFor(() =>
        expect(
          mock.sent.some(
            (frame) =>
              frame[0] === "REQ" && JSON.stringify(frame).includes('"general"'),
          ),
        ).toBe(true),
      );
      const channelReq = mock.sent.find(
        (frame) =>
          frame[0] === "REQ" && JSON.stringify(frame).includes('"general"'),
      );
      const wire = channelReq?.[1] as string;

      const msg1 = message(author, "general", "first", 1_700_000_001);
      const reaction = signed(author, {
        kind: 7,
        created_at: 1_700_000_002,
        tags: [
          ["h", "general"],
          ["e", msg1.id],
        ],
        content: "+",
      });
      const msg2 = message(author, "general", "second", 1_700_000_003);

      for (const frame of [
        ["EVENT", wire, msg1],
        ["EVENT", wire, reaction],
        ["EVENT", wire, msg2],
        ["EOSE", wire],
      ]) {
        mock.deliver(frame);
      }

      await vi.waitFor(() => expect(receivedBatches.length).toBeGreaterThan(0));
      expect(receivedBatches).toEqual([
        { ids: [msg1.id, reaction.id, msg2.id], phase: "replay" },
      ]);
    } finally {
      subscription.dispose();
    }
  });

  it("delivers consecutive kind 30078 read markers on separate boundaries", async () => {
    const viewer = keypair();
    const mock = createMockLiveSocket();
    const receivedBatches: string[][] = [];
    const verifyEvents: FullEventVerifier = async (items) =>
      items.map((item) => getEventHash(item) === item.id);
    const subscription = subscribeRelayTraffic(
      "wss://relay.example.com",
      async (template) => signed(viewer, template),
      viewer.pubkey,
      {
        state: () => {},
        receive: (events) => {
          receivedBatches.push(events.map((event) => event.id));
        },
        established: () => {},
        denied: () => {},
      },
      verifyTestSignatures,
      mock.connect,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      verifyEvents,
    );

    try {
      subscription.update(["general"], ["general"]);
      await mock.authenticate("challenge-30078");
      await vi.waitFor(() =>
        expect(
          mock.sent.some(
            (frame) =>
              frame[0] === "REQ" && JSON.stringify(frame).includes("30078"),
          ),
        ).toBe(true),
      );
      const ownReq = mock.sent.find(
        (frame) =>
          frame[0] === "REQ" && JSON.stringify(frame).includes("30078"),
      );
      const wire = ownReq?.[1] as string;

      const marker1 = signed(viewer, {
        kind: 30078,
        created_at: 1_700_000_001,
        tags: [
          ["d", "read-state:0"],
          ["t", "read-state"],
        ],
        content: "marker-1",
      });
      const marker2 = signed(viewer, {
        kind: 30078,
        created_at: 1_700_000_002,
        tags: [
          ["d", "read-state:1"],
          ["t", "read-state"],
        ],
        content: "marker-2",
      });

      for (const frame of [
        ["EVENT", wire, marker1],
        ["EVENT", wire, marker2],
        ["EOSE", wire],
      ]) {
        mock.deliver(frame);
      }

      await vi.waitFor(() => expect(receivedBatches.flat()).toHaveLength(2));
      expect(receivedBatches).toEqual([[marker1.id], [marker2.id]]);
    } finally {
      subscription.dispose();
    }
  });

  it("flushes before receive on channel change so synchronous unsubscribe drops the next channel's event", async () => {
    const viewer = keypair();
    const author = keypair();
    const mock = createMockLiveSocket();
    const receivedIds: string[] = [];
    const verifyEvents: FullEventVerifier = async (items) =>
      items.map((item) => getEventHash(item) === item.id);
    let subscription: ReturnType<typeof subscribeRelayTraffic> | undefined;
    subscription = subscribeRelayTraffic(
      "wss://relay.example.com",
      async (template) => signed(viewer, template),
      viewer.pubkey,
      {
        state: () => {},
        receive: (events) => {
          for (const event of events) receivedIds.push(event.id);
          if (receivedIds.length === 1) {
            subscription?.update(["ch-a"], ["ch-a"]);
          }
        },
        established: () => {},
        denied: () => {},
      },
      verifyTestSignatures,
      mock.connect,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      verifyEvents,
    );

    try {
      subscription.update(["ch-a", "ch-b"], ["ch-a", "ch-b"]);
      await mock.authenticate("challenge-batch");
      await vi.waitFor(() =>
        expect(
          mock.sent.some(
            (frame) =>
              frame[0] === "REQ" &&
              JSON.stringify(frame).includes('"ch-a"') &&
              JSON.stringify(frame).includes('"ch-b"'),
          ),
        ).toBe(true),
      );
      const batchReq = mock.sent.find(
        (frame) =>
          frame[0] === "REQ" &&
          JSON.stringify(frame).includes('"ch-a"') &&
          JSON.stringify(frame).includes('"ch-b"'),
      );
      const wire = batchReq?.[1] as string;

      const msgA = message(author, "ch-a", "stay", 1_700_000_010);
      const msgB = message(author, "ch-b", "unsubscribed", 1_700_000_011);

      for (const frame of [
        ["EVENT", wire, msgA],
        ["EVENT", wire, msgB],
      ]) {
        mock.deliver(frame);
      }

      await vi.waitFor(() => expect(receivedIds).toContain(msgA.id));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(receivedIds).toEqual([msgA.id]);
    } finally {
      subscription.dispose();
    }
  });

  it("delivers 44100 membership grants to receive before re-subscribing the granted channel", async () => {
    const viewer = keypair();
    const relayAdmin = keypair();
    const timeline: string[] = [];
    let trackingRegrant = false;
    const mock = createMockLiveSocket((frame) => {
      if (
        trackingRegrant &&
        frame[0] === "REQ" &&
        JSON.stringify(frame).includes('"general"')
      ) {
        timeline.push("regrant-req");
      }
    });
    const verifyEvents: FullEventVerifier = async (items) =>
      items.map((item) => getEventHash(item) === item.id);
    const subscription = subscribeRelayTraffic(
      "wss://relay.example.com",
      async (template) => signed(viewer, template),
      viewer.pubkey,
      {
        state: () => {},
        receive: (events) => {
          for (const event of events) timeline.push(`receive:${event.id}`);
        },
        established: () => {},
        denied: () => {},
      },
      verifyTestSignatures,
      mock.connect,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      verifyEvents,
    );

    try {
      subscription.update(["general"], ["general"]);
      await mock.authenticate("challenge-grant");
      await vi.waitFor(() => {
        expect(
          mock.sent.some(
            (frame) =>
              frame[0] === "REQ" && JSON.stringify(frame).includes('"general"'),
          ),
        ).toBe(true);
        expect(
          mock.sent.some(
            (frame) =>
              frame[0] === "REQ" && JSON.stringify(frame).includes("44100"),
          ),
        ).toBe(true);
      });
      const channelReqs = mock.sent.filter(
        (frame) =>
          frame[0] === "REQ" && JSON.stringify(frame).includes('"general"'),
      );
      const membershipReq = mock.sent.find(
        (frame) =>
          frame[0] === "REQ" && JSON.stringify(frame).includes("44100"),
      );
      const channelWire = channelReqs[0]?.[1] as string;
      const membershipWire = membershipReq?.[1] as string;
      for (const req of mock.sent.filter((frame) => frame[0] === "REQ")) {
        mock.deliver(["EOSE", req[1]]);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));

      trackingRegrant = true;
      const priorEvent = message(relayAdmin, "general", "prior", 1_700_000_020);
      const grantEvent = signed(relayAdmin, {
        kind: 44100,
        created_at: 1_700_000_021,
        tags: [
          ["h", "general"],
          ["p", viewer.pubkey],
        ],
        content: "",
      });
      mock.deliver(["EVENT", channelWire, priorEvent]);
      mock.deliver(["EVENT", membershipWire, grantEvent]);

      await vi.waitFor(() => expect(timeline).toContain("regrant-req"));
      expect(
        timeline.indexOf(`receive:${priorEvent.id}`),
      ).toBeGreaterThanOrEqual(0);
      expect(timeline.indexOf(`receive:${grantEvent.id}`)).toBeGreaterThan(
        timeline.indexOf(`receive:${priorEvent.id}`),
      );
      expect(timeline.indexOf(`receive:${grantEvent.id}`)).toBeLessThan(
        timeline.indexOf("regrant-req"),
      );
    } finally {
      subscription.dispose();
    }
  });
});

describe("broker-live.ts attested stream trust, message frames, and queue compaction", () => {
  it("skips remote signature verification for opted-in same-origin basic streams and coalesces bursts", async () => {
    const author = keypair();
    const events = Array.from({ length: 150 }, (_, index) =>
      message(author, "general", `burst-${index}`, 1_700_000_000 + index),
    );
    const ssePayload = events
      .map(
        (event) =>
          `event: traffic\ndata: ${JSON.stringify({
            event,
            provenance: { phase: "replay", channelId: "general" },
            interestRevision: 1,
          })}\n\n`,
      )
      .join("");

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        basicStreamResponse(stream, {
          "X-Buzz-Live-ID": "a".repeat(32),
          "X-Buzz-Live-Verified": "1",
        }),
      ),
    );

    const rejectAll = async (claims: readonly unknown[]) =>
      claims.map(() => false);
    const receivedBatches: number[] = [];
    const receivedIds: string[] = [];
    const subscription = subscribeBrokerTraffic(
      "/api/relay",
      {
        state: () => {},
        receive: (batch) => {
          receivedBatches.push(batch.length);
          for (const event of batch) receivedIds.push(event.id);
        },
        established: () => {},
        denied: () => {},
      },
      rejectAll,
      { trustHostVerification: true },
    );

    try {
      subscription.update(["general"], ["general"]);
      await vi.waitFor(() => expect(receivedIds).toHaveLength(150));
      expect(receivedIds).toEqual(events.map((event) => event.id));
      expect(receivedBatches.length).toBeLessThan(150);
    } finally {
      subscription.dispose();
    }
  });

  it("rejects forged zero-signature events when X-Buzz-Live-Verified lacks explicit same-origin basic trust", async () => {
    const author = keypair();
    const forged = forgedEvent("general", "forged-payload", 1_700_000_001);
    const valid = message(author, "general", "valid-sentinel", 1_700_000_002);
    const ssePayload = [forged, valid]
      .map(
        (event) =>
          `event: traffic\ndata: ${JSON.stringify({
            event,
            provenance: { phase: "live", channelId: "general" },
            interestRevision: 1,
          })}\n\n`,
      )
      .join("");
    const encoder = new TextEncoder();

    const cases: Array<{
      endpoint: string;
      options?: { trustHostVerification?: boolean };
      responseType: "basic" | "default";
    }> = [
      {
        endpoint: "https://untrusted.example/api/relay",
        options: { trustHostVerification: true },
        responseType: "basic",
      },
      {
        endpoint: "/api/relay",
        responseType: "basic",
      },
      {
        endpoint: "/api/relay",
        options: { trustHostVerification: true },
        responseType: "default",
      },
    ];

    for (const testCase of cases) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(ssePayload));
        },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          if (testCase.responseType === "basic") {
            return basicStreamResponse(stream, {
              "X-Buzz-Live-ID": "d".repeat(32),
              "X-Buzz-Live-Verified": "1",
            });
          }
          return new Response(stream, {
            status: 200,
            headers: {
              "Content-Type": "text/event-stream",
              "X-Buzz-Live-ID": "d".repeat(32),
              "X-Buzz-Live-Verified": "1",
            },
          });
        }),
      );

      const receivedIds: string[] = [];
      const errors: string[] = [];
      const subscription = subscribeBrokerTraffic(
        testCase.endpoint,
        {
          state: (next) => {
            if (next.error) errors.push(next.error);
          },
          receive: (batch) => {
            for (const event of batch) receivedIds.push(event.id);
          },
          established: () => {},
          denied: () => {},
        },
        verifyTestSignatures,
        testCase.options,
      );

      try {
        subscription.update(["general"], ["general"]);
        await vi.waitFor(() =>
          expect(
            errors.some((error) =>
              error.includes("malformed or invalidly signed event"),
            ),
          ).toBe(true),
        );
        expect(receivedIds).toEqual([]);
      } finally {
        subscription.dispose();
      }
    }
  });

  it("re-verifies events after reconnect omits X-Buzz-Live-Verified instead of trusting prior header admissions", async () => {
    const forged = forgedEvent("general", "forged-once", 1_700_000_010);
    const encoder = new TextEncoder();
    const frame = (event: unknown) =>
      `event: traffic\ndata: ${JSON.stringify({
        event,
        provenance: { phase: "live", channelId: "general" },
        interestRevision: 1,
      })}\n\n`;

    let streamCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) => {
        if (String(input).endsWith("/stream-interests")) {
          return Response.json({});
        }
        streamCalls++;
        if (streamCalls === 1) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(frame(forged)));
              controller.close();
            },
          });
          return basicStreamResponse(stream, {
            "X-Buzz-Live-ID": "e".repeat(32),
            "X-Buzz-Live-Verified": "1",
          });
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(frame(forged)));
          },
        });
        return basicStreamResponse(stream, {
          "X-Buzz-Live-ID": "f".repeat(32),
        });
      }),
    );

    const receivedIds: string[] = [];
    const errors: string[] = [];
    const subscription = subscribeBrokerTraffic(
      "/api/relay",
      {
        state: (next) => {
          if (next.error) errors.push(next.error);
        },
        receive: (batch) => {
          for (const event of batch) receivedIds.push(event.id);
        },
        established: () => {},
        denied: () => {},
      },
      verifyTestSignatures,
      { trustHostVerification: true },
    );

    try {
      subscription.update(["general"], ["general"]);
      await vi.waitFor(
        () =>
          expect(
            errors.some((error) =>
              error.includes("malformed or invalidly signed event"),
            ),
          ).toBe(true),
        { timeout: 5_000 },
      );
      expect(streamCalls).toBeGreaterThanOrEqual(2);
      expect(receivedIds).toEqual([forged.id]);
    } finally {
      subscription.dispose();
    }
  });

  it("coalesces message frames and isolates excluded kinds and typing frames", async () => {
    const author = keypair();
    const msg1 = message(author, "general", "m1", 1_700_000_001);
    const msg2 = message(author, "general", "m2", 1_700_000_002);
    const revoke = signed(author, {
      kind: 39002,
      created_at: 1_700_000_003,
      tags: [["d", "general"]],
      content: "",
    });
    const msg3 = message(author, "general", "m3", 1_700_000_004);
    const typing = signed(author, {
      kind: 20002,
      created_at: 1_700_000_005,
      tags: [["h", "general"]],
      content: "",
    });
    const msg4 = message(author, "general", "m4", 1_700_000_006);
    const ssePayload = [msg1, msg2, revoke, msg3, typing, msg4]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join("");

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        basicStreamResponse(stream, {
          "X-Buzz-Live-ID": "1".repeat(32),
          "X-Buzz-Live-Verified": "1",
        }),
      ),
    );

    const receivedBatches: string[][] = [];
    const subscription = subscribeBrokerTraffic(
      "/api/relay",
      {
        state: () => {},
        receive: (batch) => {
          receivedBatches.push(batch.map((event) => event.id));
        },
        established: () => {},
        denied: () => {},
      },
      verifyTestSignatures,
      { trustHostVerification: true },
    );

    try {
      subscription.update(["general"], ["general"]);
      await vi.waitFor(() => expect(receivedBatches.flat()).toHaveLength(6));
      expect(receivedBatches).toEqual([
        [msg1.id, msg2.id],
        [revoke.id],
        [msg3.id],
        [typing.id],
        [msg4.id],
      ]);
    } finally {
      subscription.dispose();
    }
  });

  it("drains and compacts queues larger than 2048 frames in FIFO order", async () => {
    const author = keypair();
    const total = 2_200;
    const events = Array.from({ length: total }, (_, index) =>
      unsigned(author, {
        kind: 9,
        content: `q-${index}`,
        created_at: 1_700_000_000 + index,
        tags: [["h", "general"]],
      }),
    );
    const encoder = new TextEncoder();
    const chunkSize = 550;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < total; offset += chunkSize) {
          const slice = events.slice(offset, offset + chunkSize);
          const payload = slice
            .map(
              (event) =>
                `event: traffic\ndata: ${JSON.stringify({
                  event,
                  provenance: { phase: "replay", channelId: "general" },
                  interestRevision: 1,
                })}\n\n`,
            )
            .join("");
          controller.enqueue(encoder.encode(payload));
        }
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        basicStreamResponse(stream, {
          "X-Buzz-Live-ID": "2".repeat(32),
          "X-Buzz-Live-Verified": "1",
        }),
      ),
    );

    const receivedIds: string[] = [];
    const subscription = subscribeBrokerTraffic(
      "/api/relay",
      {
        state: () => {},
        receive: (batch) => {
          for (const event of batch) receivedIds.push(event.id);
        },
        established: () => {},
        denied: () => {},
      },
      verifyTestSignatures,
      { trustHostVerification: true },
    );

    try {
      subscription.update(["general"], ["general"]);
      await vi.waitFor(() => expect(receivedIds).toHaveLength(total), {
        timeout: 4_000,
      });
      expect(receivedIds).toEqual(events.map((event) => event.id));
    } finally {
      subscription.dispose();
    }
  });

  it("isolates COALESCE_EXCLUDED_KINDS and typing frames onto separate delivery boundaries", async () => {
    const author = keypair();
    const msg1 = message(author, "general", "before-revoke", 1_700_000_001);
    const revoke = signed(author, {
      kind: 39002,
      created_at: 1_700_000_002,
      tags: [["d", "general"]],
      content: "",
    });
    const msg2 = message(author, "general", "after-revoke", 1_700_000_003);
    const typing = signed(author, {
      kind: 20002,
      created_at: 1_700_000_004,
      tags: [["h", "general"]],
      content: "",
    });
    const msg3 = message(author, "general", "after-typing", 1_700_000_005);
    const marker1 = signed(author, {
      kind: 30078,
      created_at: 1_700_000_006,
      tags: [["d", "read-state:0"]],
      content: "marker-1",
    });
    const marker2 = signed(author, {
      kind: 30078,
      created_at: 1_700_000_007,
      tags: [["d", "read-state:1"]],
      content: "marker-2",
    });
    const ssePayload = [msg1, revoke, msg2, typing, msg3, marker1, marker2]
      .map(
        (event) =>
          `event: traffic\ndata: ${JSON.stringify({
            event,
            provenance: { phase: "live", channelId: "general" },
            interestRevision: 1,
          })}\n\n`,
      )
      .join("");

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        basicStreamResponse(stream, {
          "X-Buzz-Live-ID": "b".repeat(32),
          "X-Buzz-Live-Verified": "1",
        }),
      ),
    );

    const receivedBatches: string[][] = [];
    const subscription = subscribeBrokerTraffic(
      "/api/relay",
      {
        state: () => {},
        receive: (batch) => {
          receivedBatches.push(batch.map((event) => event.id));
        },
        established: () => {},
        denied: () => {},
      },
      verifyTestSignatures,
      { trustHostVerification: true },
    );

    try {
      subscription.update(["general"], ["general"]);
      await vi.waitFor(() => expect(receivedBatches.flat()).toHaveLength(7));
      expect(receivedBatches).toEqual([
        [msg1.id],
        [revoke.id],
        [msg2.id],
        [typing.id],
        [msg3.id],
        [marker1.id],
        [marker2.id],
      ]);
    } finally {
      subscription.dispose();
    }
  });

  it("re-checks channel subscription after flushing a previous channel so synchronous unsubscribe drops the next event", async () => {
    const author = keypair();
    const msgA = message(author, "ch-a", "stay", 1_700_000_010);
    const msgB = message(author, "ch-b", "unsubscribed", 1_700_000_011);
    const ssePayload = [
      { event: msgA, channelId: "ch-a" },
      { event: msgB, channelId: "ch-b" },
    ]
      .map(
        ({ event, channelId }) =>
          `event: traffic\ndata: ${JSON.stringify({
            event,
            provenance: { phase: "live", channelId },
            interestRevision: 1,
          })}\n\n`,
      )
      .join("");

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) => {
        if (String(input).endsWith("/stream-interests"))
          return Response.json({});
        return basicStreamResponse(stream, {
          "X-Buzz-Live-ID": "c".repeat(32),
          "X-Buzz-Live-Verified": "1",
        });
      }),
    );

    const receivedIds: string[] = [];
    let subscription: ReturnType<typeof subscribeBrokerTraffic> | undefined;
    subscription = subscribeBrokerTraffic(
      "/api/relay",
      {
        state: () => {},
        receive: (batch) => {
          for (const event of batch) receivedIds.push(event.id);
          if (receivedIds.length === 1) {
            subscription?.update(["ch-a"], ["ch-a"]);
          }
        },
        established: () => {},
        denied: () => {},
      },
      verifyTestSignatures,
      { trustHostVerification: true },
    );

    try {
      subscription.update(["ch-a", "ch-b"], ["ch-a", "ch-b"]);
      await vi.waitFor(() => expect(receivedIds).toContain(msgA.id));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(receivedIds).toEqual([msgA.id]);
    } finally {
      subscription.dispose();
    }
  });
});
