import { afterEach, describe, expect, it, vi } from "vitest";

const sessions = vi.hoisted(() => [] as unknown[]);

vi.mock("../features/relay/transport", () => ({
  connectSignedTransport: vi.fn(async () => ({
    viewer: "a".repeat(64),
    writer: {
      sign: async (template: { kind: number; content: string }) => ({
        ...template,
        pubkey: "a".repeat(64),
        id: "e".repeat(64),
        sig: "f".repeat(128),
      }),
      publish: async (event: { id: string }) => event.id,
    },
  })),
}));
vi.mock("../features/relay/session", () => ({
  createRelaySession: (transport: unknown) => {
    sessions.push(transport);
    return { session: {}, restore: async () => {}, dispose: () => {} };
  },
}));

import { connectAgent } from "./agent-connection";
import type { RelayWriter, Signer } from "../features/relay/transport";

afterEach(() => {
  sessions.length = 0;
  vi.unstubAllGlobals();
});

function relayAdvertising(info: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ self: "b".repeat(64), ...info })),
  );
}

describe("connectAgent", () => {
  it("test_relay_with_channel_labels_exposes_channel_identity", async () => {
    relayAdvertising({
      supported_extensions: ["nip-cl", "buzz-search-sort"],
      artifacts: { sync: { version: 1 } },
    });
    await connectAgent({} as Signer, "https://relay.example");
    expect(sessions[0]).toMatchObject({
      channelIdentity: true,
      searchSort: true,
      artifactSync: true,
      archiveAuthority: "b".repeat(64),
    });
  });

  it("test_relay_without_extensions_leaves_capabilities_off", async () => {
    relayAdvertising({});
    await connectAgent({} as Signer, "https://relay.example");
    expect(sessions[0]).not.toHaveProperty("channelIdentity");
    expect(sessions[0]).not.toHaveProperty("artifactSync");
  });

  const artifacts = {
    supported_extensions: ["nip-cl", "nip-ar"],
    artifacts: { version: 1, revision_kind: 45010 },
  };
  const writerOf = () =>
    (sessions[0] as { configArtifacts: RelayWriter }).configArtifacts;
  const template = (kind: number, content = "") => ({
    kind,
    content,
    created_at: 1,
    tags: [],
  });

  it("test_an_artifact_relay_gets_a_writer_for_the_agents_own_revisions", async () => {
    relayAdvertising(artifacts);
    await connectAgent({} as Signer, "https://relay.example");
    const writer = writerOf();
    const signal = new AbortController().signal;
    const event = await writer.sign(template(45010, "{}"), signal);
    expect(await writer.publish(event, signal)).toBe(event.id);
    await expect(writer.sign(template(1), signal)).rejects.toThrow();
  });

  it("test_a_revision_over_the_relays_smaller_limit_is_refused", async () => {
    relayAdvertising({ ...artifacts, limitation: { max_message_length: 600 } });
    await connectAgent({} as Signer, "https://relay.example");
    const signal = new AbortController().signal;
    await expect(
      writerOf().sign(template(45010, "x".repeat(600)), signal),
    ).rejects.toThrow("size limit");
    await expect(
      writerOf().sign(template(45010), signal),
    ).resolves.toBeDefined();
  });

  it("test_a_relay_without_artifacts_gets_no_writer", async () => {
    relayAdvertising({ supported_extensions: ["nip-cl"] });
    await connectAgent({} as Signer, "https://relay.example");
    expect(writerOf()).toBeUndefined();
  });
});
