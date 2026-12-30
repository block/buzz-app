import { createHash } from "node:crypto";
import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "nostr-tools/utils";
import type { EventTemplate } from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemberAdministration } from "../channel-members/administration";
import { PublishRejected } from "../relay/outbox";
import type { ChannelSummary } from "../relay/contracts";
import type { RelayEvent } from "../relay/events";
import { keypair, signed } from "../relay/testing";
import type { RelaySession } from "../relay/session";
import { ARTIFACT_MAX_EVENT_BYTES, uuidv5 } from "./agent-config-artifacts";
import {
  attentionSupport,
  BUZZ_TEAM_IMPORT_NS,
  configSupport,
  createConfigChannels,
  importedTeamId,
  teamSubject,
} from "./config-channels";

const owner = "a".repeat(64);
const agent = "b".repeat(64);
const noRelay = { read: async () => [], relayAuthor: "c".repeat(64) };
const artifacts = { version: 1, revision_kind: 45010, modes: ["current"] };

describe("relay support", () => {
  it("needs NIP-CL and NIP-AR as each advertises itself, and nothing more", () => {
    expect(
      configSupport({ supported_extensions: ["nip-cl", "nip-ar"], artifacts }),
    ).toEqual({ supported: true, maxEventBytes: ARTIFACT_MAX_EVENT_BYTES });
    expect(
      configSupport({ supported_extensions: ["nip-ar"], artifacts }),
    ).toMatchObject({ supported: false });
    expect(
      configSupport({ supported_extensions: ["nip-cl"], artifacts }),
    ).toMatchObject({ supported: false });
    expect(
      configSupport({ supported_extensions: ["nip-cl", "nip-ar"] }),
    ).toMatchObject({ supported: false });
    expect(configSupport(null)).toMatchObject({ supported: false });
  });

  it("holds attention only with a head sync of a full attention set", () => {
    const relay = (sync: object, modes = ["current", "head"]) => ({
      supported_extensions: ["nip-cl", "nip-ar"],
      artifacts: { ...artifacts, modes, sync },
    });
    expect(attentionSupport(relay({ version: 1, max_events: 500 }))).toBe(true);
    expect(attentionSupport(relay({ version: 1, max_events: 499 }))).toBe(
      false,
    );
    expect(attentionSupport(relay({ version: 1, max_events: 500.5 }))).toBe(
      false,
    );
    expect(attentionSupport(relay({ version: 1 }))).toBe(false);
    expect(
      attentionSupport(relay({ version: 1, max_events: 500 }, ["current"])),
    ).toBe(false);
    expect(attentionSupport(relay({ version: 2, max_events: 500 }))).toBe(
      false,
    );
    expect(
      attentionSupport({
        ...relay({ version: 1, max_events: 500 }),
        supported_extensions: ["nip-ar"],
      }),
    ).toBe(false);
  });

  it("keeps signed artifacts within a smaller advertised frame", () => {
    expect(
      configSupport({
        supported_extensions: ["nip-cl", "nip-ar"],
        artifacts,
        limitation: { max_message_length: 262_144 },
      }),
    ).toEqual({ supported: true, maxEventBytes: 262_144 - 16 });
  });
});

function channel(overrides: Partial<ChannelSummary>): ChannelSummary {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Agent config",
    channelType: "system",
    visibility: "private",
    creator: owner,
    labels: ["agent-config", agent],
    ...overrides,
  } as ChannelSummary;
}

function fakeSession(found: ChannelSummary[][]) {
  const findLabeled = vi.fn(async () => found.shift() ?? []);
  const create = vi.fn(async () => "22222222-2222-4222-8222-222222222222");
  const session = {
    channels: { findLabeled },
    channelCreation: { create },
    channelLifecycle: { available: true, run: vi.fn(async () => {}) },
  } as unknown as RelaySession;
  return { session, findLabeled, create };
}

describe("config channels", () => {
  it("selects the oldest verified config channel, archived included, never by label alone", async () => {
    const oldest = channel({ archived: true });
    const { session, findLabeled } = fakeSession([
      [
        channel({ id: "x", channelType: "stream" }),
        channel({ id: "y", creator: agent }),
        channel({ id: "z", labels: [agent] }),
        // An open channel would show its records to anyone.
        channel({ id: "open", visibility: "public" }),
        channel({ id: "unknown", visibility: undefined }),
        oldest,
        channel({ id: "newer" }),
      ],
    ]);
    const found = await createConfigChannels(session, owner, noRelay).find(
      "agent-config",
      agent,
    );
    expect(found).toEqual({
      id: oldest.id,
      archived: true,
      members: undefined,
    });
    // The family label never shares the subject's #t filter.
    expect(findLabeled).toHaveBeenCalledWith(
      { creator: owner, label: agent },
      { consistency: "strong" },
    );
  });

  it("keeps an agent's attention channel apart from its config channel", async () => {
    const config = channel({ id: "config" });
    const attention = channel({
      id: "attention",
      labels: ["agent-attention", agent],
      members: [owner, agent],
    });
    const { session } = fakeSession([
      [config, attention],
      [config, attention],
    ]);
    const channels = createConfigChannels(session, owner, noRelay);
    expect((await channels.find("agent-attention", agent))?.id).toBe(
      "attention",
    );
    expect((await channels.find("agent-config", agent))?.id).toBe("config");
  });

  it("creates a private system channel with both labels only when none is found", async () => {
    const label = await teamSubject("team-1");
    const created = channel({
      id: "22222222-2222-4222-8222-222222222222",
      labels: ["team-config", label],
    });
    const { session, create } = fakeSession([[], [created]]);
    const result = await createConfigChannels(session, owner, noRelay).ensure(
      "team-config",
      label,
      "Team config",
    );
    expect(create).toHaveBeenCalledWith({
      name: "Team config",
      visibility: "private",
      labels: ["team-config", label],
      system: true,
    });
    expect(result.id).toBe(created.id);
  });

  it("lists each team channel under its subject label, never the family label", async () => {
    const label = await teamSubject("team-1");
    const created = channel({
      id: "22222222-2222-4222-8222-222222222222",
      labels: ["team-config", label],
    });
    const { session } = fakeSession([[created]]);
    const teams = await createConfigChannels(session, owner, noRelay).teams();
    expect(teams).toEqual([expect.objectContaining({ id: created.id, label })]);
  });

  it("lists the oldest verified agent config channel per pubkey, archived included", async () => {
    const second = "d".repeat(64);
    const archivedOldest = channel({
      id: "archived-oldest",
      archived: true,
      labels: ["agent-config", agent],
      members: [owner, agent],
    });
    const activeSecond = channel({
      id: "active-second",
      labels: ["agent-config", second],
      members: [owner, second],
    });
    const { session, findLabeled } = fakeSession([
      [
        channel({ id: "wrong-type", channelType: "stream" }),
        channel({ id: "wrong-creator", creator: second }),
        channel({ id: "open", visibility: "public" }),
        channel({ id: "wrong-family", labels: ["agent-attention", agent] }),
        archivedOldest,
        channel({ id: "newer-for-first", labels: ["agent-config", agent] }),
        activeSecond,
      ],
    ]);
    const found = await createConfigChannels(session, owner, noRelay).agents();
    expect(found).toEqual(
      new Map([
        [
          agent,
          { id: archivedOldest.id, archived: true, members: [owner, agent] },
        ],
        [
          second,
          { id: activeSecond.id, archived: false, members: [owner, second] },
        ],
      ]),
    );
    expect(findLabeled).toHaveBeenCalledWith(
      { creator: owner, label: "agent-config" },
      { consistency: "strong", complete: true },
    );
  });

  it("marks cached summaries without hiding members from other callers", async () => {
    const cached = channel({
      id: "cached-room",
      cached: true,
      labels: ["agent-config", agent],
      members: [owner, agent],
    });
    const { session } = fakeSession([[cached]]);
    const found = await createConfigChannels(session, owner, noRelay).agents();
    expect(found?.get(agent)).toEqual({
      id: "cached-room",
      archived: false,
      members: [owner, agent],
      cached: true,
    });
  });

  it("reuses an existing channel without creating", async () => {
    const { session, create } = fakeSession([[channel({})]]);
    await createConfigChannels(session, owner, noRelay).ensure(
      "agent-config",
      agent,
      "Agent config",
    );
    expect(create).not.toHaveBeenCalled();
  });
});

describe("import identity", () => {
  it("derives the namespace and team id from the fixed name bytes", async () => {
    // Golden values from Python's uuid.uuid5.
    expect(
      await uuidv5(
        "6ba7b811-9dad-11d1-80b4-00c04fd430c8",
        "https://buzz.block.xyz/ns/team-import/v1",
      ),
    ).toBe(BUZZ_TEAM_IMPORT_NS);
    const input = {
      owner: "A".repeat(64),
      community: "11111111-1111-4111-8111-111111111111",
      source: "local-team",
      sourceId: "beta-team-1",
    } as const;
    expect(await importedTeamId(input)).toBe(
      "41c93f26-99b4-549e-87d2-e94d97b1246c",
    );
    expect(
      await importedTeamId({ ...input, source: "old-buzz-team" }),
    ).not.toBe("41c93f26-99b4-549e-87d2-e94d97b1246c");
  });
});

describe("config channel membership and lifecycle", () => {
  const me = keypair();
  const relay = keypair();
  const botKey = keypair();
  const bot = botKey.pubkey;
  const id = "11111111-1111-4111-8111-111111111111";
  /** The agent's profile with a NIP-OA `auth` tag signed by `by` under `conditions`. */
  const profile = (by = me, conditions = "") =>
    signed(botKey, {
      kind: 0,
      content: "{}",
      tags: [
        [
          "auth",
          by.pubkey,
          conditions,
          bytesToHex(
            schnorr.sign(
              new Uint8Array(
                createHash("sha256")
                  .update(`nostr:agent-auth:${bot}:${conditions}`)
                  .digest(),
              ),
              by.secret,
            ),
          ),
        ],
      ],
    });

  /** The real member administration over a channel of `type` where the
   * viewer holds `mine` and the agent `theirs` (none: not a member). */
  function members(
    publish: (event: RelayEvent) => "applied" | "ignored",
    {
      type = "system",
      mine = "owner",
      theirs = "bot" as string | null,
      profiles = [profile()],
      onRead = undefined as
        | ((read: number, land: () => void) => Promise<void> | void)
        | undefined,
    } = {},
  ) {
    let botRole: string | undefined = theirs ?? undefined;
    let reads = 0;
    const elevated = mine === "owner" || mine === "admin";
    const roster = () => [
      signed(relay, {
        kind: 39000,
        content: "",
        tags: [["d", id], ["t", type], ["private"]],
      }),
      signed(relay, {
        kind: 39001,
        content: "",
        tags: [["d", id], ...(elevated ? [["p", me.pubkey, mine]] : [])],
      }),
      signed(relay, {
        kind: 39002,
        content: "",
        tags: [
          ["d", id],
          ["p", me.pubkey, "", mine],
          ...(botRole ? [["p", bot, "", botRole]] : []),
        ],
      }),
    ];
    const admin = createMemberAdministration({
      reader: {
        read: async () => {
          // `land`: another device's add of the agent takes effect.
          await onRead?.(++reads, () => {
            botRole = "bot";
          });
          return roster();
        },
      } as never,
      writer: {
        sign: async (template: EventTemplate) => signed(me, template),
        publish: async (event: RelayEvent) => {
          if (publish(event) !== "applied") return;
          // The relay records exactly the requested role (side_effects.rs
          // handle_put_user).
          botRole =
            event.kind === 9001
              ? undefined
              : event.tags.find(([key]) => key === "role")?.[1];
        },
      } as never,
      viewer: me.pubkey,
      relayAuthor: relay.pubkey,
      canAccess: () => true,
      acceptDiscovery() {},
    });
    const session = {
      memberAdministration: admin.capability,
    } as unknown as RelaySession;
    return createConfigChannels(session, me.pubkey, {
      read: async () => profiles,
      relayAuthor: relay.pubkey,
    });
  }

  it("adds a non-member to a system channel as member, confirmed by readback", async () => {
    const published: RelayEvent[] = [];
    const channels = members(
      (event) => {
        published.push(event);
        return "applied";
      },
      { theirs: null },
    );
    expect(await channels.addMember(id, bot)).toEqual({ status: "confirmed" });
    expect(published.map((e) => [e.kind, e.tags])).toEqual([
      [
        9000,
        [
          ["h", id],
          ["p", bot],
          ["role", "member"],
        ],
      ],
    ]);
  });

  it("refuses an add on a stream channel, by a plain member, or for an existing member", async () => {
    const publish = vi.fn(() => "applied" as const);
    for (const options of [
      { type: "stream", theirs: null },
      { mine: "member", theirs: null },
      { theirs: "guest" },
    ]) {
      const result = await members(publish, options).addMember(id, bot);
      expect(result.status).not.toBe("uncertain");
      if (options.theirs) expect(result).toEqual({ status: "confirmed" });
      else expect(result.status).toBe("failed");
    }
    expect(publish).not.toHaveBeenCalled();
  });

  it("refuses to add an agent this owner can't prove it owns", async () => {
    const publish = vi.fn(() => "applied" as const);
    for (const profiles of [
      [],
      [profile(keypair())],
      [profile(me, "kind=1")],
      [profile(me, "created_at<1")],
      [{ ...profile(), tags: [...profile().tags, ...profile().tags] }],
    ]) {
      expect(
        await members(publish, { theirs: null, profiles }).addMember(id, bot),
      ).toEqual({ status: "failed", error: "Not an agent you own" });
    }
    expect(publish).not.toHaveBeenCalled();
  });

  describe("when another device adds the agent too", () => {
    const counting = () => {
      const published: RelayEvent[] = [];
      const publish = (event: RelayEvent) => {
        published.push(event);
        return "ignored" as const;
      };
      return { published, publish };
    };
    /** Runs `work` to its end, firing each timer it sets only once its real
     * work so far has run: a slow signature check can't leave a recheck
     * waiting on a clock that stopped, or fire the recheck limit early. */
    async function settle<T>(work: Promise<T>) {
      let done = false;
      const end = () => {
        done = true;
      };
      work.then(end, end);
      for (;;) {
        await new Promise((resolve) => setImmediate(resolve));
        if (done) return work;
        await vi.advanceTimersToNextTimerAsync();
      }
    }
    beforeEach(() =>
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }),
    );
    afterEach(() => vi.useRealTimers());

    it("confirms an uncertain add once a later read shows the agent, sending one add", async () => {
      const { published, publish } = counting();
      const channels = members(publish, {
        theirs: null,
        onRead: (read, land) => {
          if (read === 5) land();
        },
      });
      expect(await settle(channels.addMember(id, bot))).toEqual({
        status: "confirmed",
      });
      expect(published).toHaveLength(1);
    });

    it("confirms a refused add when the other device's add landed before the send", async () => {
      const { published, publish } = counting();
      const channels = members(publish, {
        theirs: null,
        onRead: (read, land) => {
          if (read === 2) land();
        },
      });
      expect(await settle(channels.addMember(id, bot))).toEqual({
        status: "confirmed",
      });
      expect(published).toHaveLength(0);
    });

    it("keeps the original result when no fresh read shows the agent", async () => {
      const { published, publish } = counting();
      const channels = members(publish, { theirs: null });
      expect(await settle(channels.addMember(id, bot))).toMatchObject({
        status: "uncertain",
      });
      expect(published).toHaveLength(1);
    });

    it("keeps the failure when the recheck's read fails over an old roster showing the agent", async () => {
      const { published, publish } = counting();
      const channels = members(publish, {
        onRead: (read) => {
          if (read > 1) throw new Error("read failed");
        },
      });
      // The first add finds the agent already there, leaving that roster.
      expect(await channels.addMember(id, bot)).toEqual({
        status: "confirmed",
      });
      expect(await settle(channels.addMember(id, bot))).toEqual({
        status: "failed",
        error: "read failed",
      });
      expect(published).toHaveLength(0);
    });

    it("stops the recheck when setup is cancelled during a read", async () => {
      const { publish } = counting();
      const controller = new AbortController();
      const channels = members(publish, {
        theirs: null,
        onRead: (read, land) => {
          if (read < 5) return;
          controller.abort();
          land();
          return new Promise(() => {});
        },
      });
      expect(
        await settle(channels.addMember(id, bot, controller.signal)),
      ).toMatchObject({ status: "uncertain" });
    });
  });

  it("removes the agent with its verified bot role and confirms by readback", async () => {
    const published: RelayEvent[] = [];
    const channels = members((event) => {
      published.push(event);
      return "applied";
    });
    expect(await channels.removeMember(id, bot)).toEqual({
      status: "confirmed",
    });
    expect(published.map((e) => e.kind)).toEqual([9001]);
  });

  it("reports uncertain when readback can't confirm a published removal", async () => {
    const channels = members(() => "ignored");
    expect(await channels.removeMember(id, bot)).toMatchObject({
      status: "uncertain",
    });
  });

  it("reports failed when the relay refuses the removal", async () => {
    const channels = members(() => {
      throw new PublishRejected("restricted: no");
    });
    expect(await channels.removeMember(id, bot)).toMatchObject({
      status: "failed",
    });
  });

  it("answers archived only from one strong relay-signed metadata event", async () => {
    const meta = (tags: string[][], by = relay) =>
      signed(by, { kind: 39000, content: "", tags: [["d", id], ...tags] });
    let answer: RelayEvent[] = [];
    const read = vi.fn(async () => answer);
    const channels = createConfigChannels({} as RelaySession, me.pubkey, {
      read,
      relayAuthor: relay.pubkey,
    });
    answer = [meta([["archived", "true"]])];
    expect(await channels.archived(id)).toBe(true);
    expect(read).toHaveBeenCalledWith(
      [expect.objectContaining({ "#d": [id], consistency: "strong" })],
      expect.anything(),
    );
    answer = [meta([])];
    expect(await channels.archived(id)).toBe(false);
    for (const wrong of [[], [meta([], me)], [meta([]), meta([])]]) {
      answer = wrong;
      await expect(channels.archived(id)).rejects.toThrow();
    }
  });
});
