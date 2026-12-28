// @vitest-environment node
import { decrypt, encrypt, getConversationKey } from "nostr-tools/nip44";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import { bytesToHex } from "nostr-tools/utils";
import { expect, it, vi } from "vitest";
import { remoteStop } from "../features/agents/remote-stop";
import type { LocalWork } from "../features/agents/local-activity";
import type { RelayEvent } from "../features/relay/events";
import { hostControl } from "./agent-control";
import type { HostedAgent } from "./native";

const NOW = 1_800_000_000;
const ownerKey = generateSecretKey();
const owner = getPublicKey(ownerKey);
const agentKey = generateSecretKey();
const pubkey = getPublicKey(agentKey);
const agent = {
  pubkey,
  key: bytesToHex(agentKey),
  relay: "wss://relay.example",
  auth: ["auth", owner, "", "c".repeat(128)],
} as unknown as HostedAgent;
const body = { type: "cancel_turn", channelId: "general", requestId: "r1" };

const frame = (
  options: Partial<{
    signer: Uint8Array;
    at: number;
    plaintext: string;
    tags: string[][];
  }> = {},
) => {
  const signer = options.signer ?? ownerKey;
  return finalizeEvent(
    {
      kind: 24200,
      created_at: options.at ?? NOW,
      tags: options.tags ?? [
        ["p", pubkey],
        ["agent", pubkey],
        ["frame", "control"],
      ],
      content: encrypt(
        options.plaintext ?? JSON.stringify(body),
        getConversationKey(signer, pubkey),
      ),
    },
    signer,
  ) as unknown as RelayEvent;
};

const control = (fetcher: typeof fetch = fetch) =>
  hostControl(
    () => [agent],
    fetcher,
    () => NOW,
  );

it("test_valid_stop_interrupts_the_turn_and_answers_without_auth", async () => {
  const posted: { url: string; event: RelayEvent }[] = [];
  const fetcher = vi.fn(
    async (url: string | URL | Request, init?: RequestInit) => {
      posted.push({ url: String(url), event: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ accepted: true }));
    },
  ) as unknown as typeof fetch;
  const { decodeControl, answerControl } = control(fetcher);
  const work = {
    stoppable: true,
    scope: "s",
    agent: pubkey,
    channelId: "general",
    thread: false,
  } as unknown as LocalWork;
  const interrupt = vi.fn(async () => {});
  await remoteStop(frame(), "s", {
    decode: (event) => decodeControl(agent, event),
    work: () => [work],
    interrupt,
    answer: (result) => answerControl(agent, result),
  });
  expect(interrupt).toHaveBeenCalledWith(work);
  expect(posted).toHaveLength(1);
  const { url, event } = posted[0] ?? ({} as never);
  expect(url).toBe("https://relay.example/events");
  expect(event.pubkey).toBe(pubkey);
  expect(event.tags).toEqual([
    ["p", owner],
    ["agent", pubkey],
    ["frame", "telemetry"],
  ]);
  expect(
    JSON.parse(decrypt(event.content, getConversationKey(ownerKey, pubkey))),
  ).toEqual({
    kind: "control_result",
    channelId: "general",
    payload: { type: "cancel_turn", status: "sent", requestId: "r1" },
  });
});

it("test_thread_stop_decodes_its_thread", async () => {
  const threadRootId = "d".repeat(64);
  const plaintext = JSON.stringify({
    ...body,
    type: "cancel_thread_turn",
    threadRootId,
  });
  const event = frame({ plaintext });
  await expect(control().decodeControl(agent, event)).resolves.toEqual({
    eventId: event.id,
    agent: pubkey,
    request: { ...body, type: "cancel_thread_turn", threadRootId },
  });
});

it("test_bad_frames_are_rejected", async () => {
  const { decodeControl } = control();
  // Only the signature changes, so the ciphertext still decrypts.
  const forged = { ...frame(), sig: "0".repeat(128) };
  const cases: [string, RelayEvent, RegExp][] = [
    ["bad signature", forged as RelayEvent, /Invalid/],
    ["wrong signer", frame({ signer: generateSecretKey() }), /Invalid/],
    ["stale", frame({ at: NOW - 301 }), /Invalid/],
    ["future", frame({ at: NOW + 301 }), /Invalid/],
    [
      "extra p tag",
      frame({
        tags: [
          ["p", pubkey],
          ["p", owner],
          ["agent", pubkey],
          ["frame", "control"],
        ],
      }),
      /Invalid/,
    ],
    [
      "oversized",
      frame({ plaintext: JSON.stringify({ ...body, pad: "x".repeat(4100) }) }),
      /Invalid/,
    ],
    [
      "bad channel",
      frame({ plaintext: JSON.stringify({ ...body, channelId: "a b" }) }),
      /Invalid/,
    ],
    [
      "bad request id",
      frame({ plaintext: JSON.stringify({ ...body, requestId: "" }) }),
      /Invalid/,
    ],
    [
      "bad thread root",
      frame({
        plaintext: JSON.stringify({
          ...body,
          type: "cancel_thread_turn",
          threadRootId: "X",
        }),
      }),
      /Invalid/,
    ],
    [
      "unsupported",
      frame({ plaintext: JSON.stringify({ ...body, type: "restart" }) }),
      /Unsupported/,
    ],
  ];
  for (const [name, event, error] of cases)
    await expect(decodeControl(agent, event), name).rejects.toThrow(error);
});

it("test_replayed_frame_is_rejected", async () => {
  const { decodeControl } = control();
  const event = frame();
  await decodeControl(agent, event);
  await expect(decodeControl(agent, event)).rejects.toThrow(/already handled/);
});

it("test_replay_cache_fails_closed_when_full", async () => {
  const { decodeControl } = hostControl(
    () => [agent],
    fetch,
    () => NOW,
    4,
  );
  for (let i = 0; i < 4; i++)
    await decodeControl(agent, frame({ at: NOW - (i % 2) }));
  await expect(decodeControl(agent, frame())).rejects.toThrow(
    /already handled/,
  );
});
