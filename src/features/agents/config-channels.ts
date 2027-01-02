// Agent and team config channels (NIP-AP "Config channels"): the relay
// support check, labels, and the only calls this app makes into the NIP-CL
// system-channel API.
import { HEAD_LIMIT } from "./attention-relay";
import {
  administerMember,
  type MemberResult,
} from "../channel-members/administration";
import {
  type MemberChange,
  type MemberRole,
  memberChangeConfirmed,
} from "../channel-members/administration-protocol";
import type { ChannelSummary } from "../relay/contracts";
import type { RelayEvent } from "../relay/events";
import type { RelaySession } from "../relay/session";
import {
  ARTIFACT_MAX_EVENT_BYTES,
  type SnapshotRead,
  teamLabel,
  uuidv5,
} from "./agent-config-artifacts";
import { attestedOwner } from "./owner-attestation";

export type ConfigFamily = "agent-config" | "team-config";
/** Every NIP-AP channel family: the config ones, and the agent's attention
 * channel, whose artifacts NIP-AP "Agent attention" defines. */
export type ChannelFamily = ConfigFamily | "agent-attention";

/** What the relay's NIP-11 document lets config use, or why it can't. */
export type ConfigSupport =
  | Readonly<{ supported: true; maxEventBytes: number }>
  | Readonly<{ supported: false; reason: string }>;

/** `["EVENT",` + `]`: the frame around a signed event. */
const FRAME_WRAPPER_BYTES = 16;

/** NIP-AP "Relay support": NIP-CL system channels and labels (`nip-cl`) and
 * NIP-AR artifacts (`nip-ar` with its `artifacts` descriptor), each as its own
 * spec advertises it. The writer also keeps every signed event within the
 * relay's advertised frame limit. */
export function configSupport(info: unknown): ConfigSupport {
  const doc = (info && typeof info === "object" ? info : {}) as Record<
    string,
    unknown
  >;
  const extensions = Array.isArray(doc.supported_extensions)
    ? doc.supported_extensions
    : [];
  if (!extensions.includes("nip-cl"))
    return { supported: false, reason: "no NIP-CL system channels" };
  const artifacts = doc.artifacts as Record<string, unknown> | undefined;
  if (
    !extensions.includes("nip-ar") ||
    artifacts?.version !== 1 ||
    artifacts.revision_kind !== 45010
  )
    return { supported: false, reason: "no NIP-AR artifacts" };
  const frame = (doc.limitation as Record<string, unknown> | undefined)
    ?.max_message_length;
  const advertised =
    typeof frame === "number" && Number.isSafeInteger(frame) && frame > 0
      ? frame - FRAME_WRAPPER_BYTES
      : ARTIFACT_MAX_EVENT_BYTES;
  return {
    supported: true,
    maxEventBytes: Math.min(ARTIFACT_MAX_EVENT_BYTES, advertised),
  };
}

/** Whether the relay can hold an agent's attention (NIP-AP): config
 * channels, plus a complete head sync of a full attention set. */
export function attentionSupport(info: unknown) {
  if (!configSupport(info).supported) return false;
  const artifacts = (info as Record<string, unknown>).artifacts as
    | {
        modes?: unknown;
        sync?: { version?: unknown; max_events?: unknown };
      }
    | undefined;
  const max = artifacts?.sync?.max_events;
  return (
    artifacts?.sync?.version === 1 &&
    Array.isArray(artifacts.modes) &&
    artifacts.modes.includes("head") &&
    Number.isSafeInteger(max) &&
    (max as number) >= HEAD_LIMIT
  );
}
const PUBKEY = /^[0-9a-f]{64}$/;

/** The subject label of an agent's or team's config channel. */
export const agentSubject = (pubkey: string) => {
  if (!PUBKEY.test(pubkey)) throw new Error("Invalid agent pubkey");
  return pubkey;
};
export const teamSubject = (team: string) => teamLabel(team);

/** UUIDv5(RFC 4122 URL namespace, "https://buzz.block.xyz/ns/team-import/v1"). */
export const BUZZ_TEAM_IMPORT_NS = "e73a27cc-feca-5161-82dd-620356b374a9";

/** The deterministic team id for an imported old Buzz team or a migrated
 * local team (plan §6.3): every device and every rerun computes the same id,
 * so concurrent imports converge on one config channel. */
export function importedTeamId(
  input: Readonly<{
    owner: string;
    community: string;
    source: "old-buzz-team" | "local-team";
    sourceId: string;
  }>,
) {
  return uuidv5(
    BUZZ_TEAM_IMPORT_NS,
    `v1\n${input.owner.toLowerCase()}\n${input.community.toLowerCase()}\n${input.source}\n${input.sourceId}`,
  );
}

export type ConfigChannel = Readonly<{
  id: string;
  archived: boolean;
  members?: readonly string[] | undefined;
  cached?: true;
}>;

/** A verified config channel of `family` for `subject`, made by `owner`.
 * Only a private one: an open channel would show its records to anyone. */
const isConfig = (
  channel: ChannelSummary,
  owner: string,
  family: ChannelFamily,
  subject: string,
) =>
  channel.channelType === "system" &&
  channel.visibility === "private" &&
  channel.creator === owner &&
  !!channel.labels?.includes(family) &&
  !!channel.labels.includes(subject);

export type { MemberResult };

export function createConfigChannels(
  session: RelaySession,
  owner: string,
  relay: Readonly<{ read: SnapshotRead; relayAuthor: string }>,
) {
  /** The selected config channel, archived ones included, or undefined when a
   * complete strong lookup found none. Throws when it can't tell. The family
   * label never joins the subject's `#t` filter (values in one filter OR). */
  async function find(
    family: ChannelFamily,
    subject: string,
    signal?: AbortSignal,
  ): Promise<ConfigChannel | undefined> {
    const findLabeled = session.channels.findLabeled;
    if (!findLabeled) throw new Error("Config channels are unavailable");
    const found = await findLabeled(
      { creator: owner, label: subject },
      { consistency: "strong", ...(signal ? { signal } : {}) },
    );
    // Oldest first already (NIP-CL "Choosing one channel"); others are never
    // archived or deleted for not being selected.
    const selected = found.find((channel) =>
      isConfig(channel, owner, family, subject),
    );
    return selected && view(selected);
  }

  /** The owner's team config channels, archived ones included: the selected
   * (oldest) one per subject label, with that label. */
  async function teams(signal?: AbortSignal) {
    const findLabeled = session.channels.findLabeled;
    if (!findLabeled) throw new Error("Config channels are unavailable");
    const found = await findLabeled(
      { creator: owner, label: "team-config" },
      { consistency: "strong", ...(signal ? { signal } : {}) },
    );
    const selected = new Map<string, ConfigChannel & { label: string }>();
    for (const channel of found) {
      // The family label also starts with "team-"; the subject is the other.
      const label = channel.labels?.find(
        (l) => l !== "team-config" && l.startsWith("team-"),
      );
      if (
        label &&
        !selected.has(label) &&
        isConfig(channel, owner, "team-config", label)
      )
        selected.set(label, { ...view(channel), label });
    }
    return [...selected.values()];
  }

  /** The owner's agent config channels, archived ones included: the selected
   * (oldest) one per agent pubkey. With `subjects`, resolves only channels for
   * those agent pubkeys so unrelated channels cannot split or fail the batch.
   * Returns `undefined` when the raw page truncated newest-first, so callers
   * fall back to targeted lookups. */
  async function agents(
    signal?: AbortSignal,
    subjects?: readonly string[],
  ): Promise<ReadonlyMap<string, ConfigChannel> | undefined> {
    const findLabeled = session.channels.findLabeled;
    if (!findLabeled) throw new Error("Config channels are unavailable");
    const found = await findLabeled(
      { creator: owner, label: "agent-config" },
      {
        consistency: "strong",
        complete: true,
        ...(subjects ? { anyLabel: subjects } : {}),
        ...(signal ? { signal } : {}),
      },
    );
    if (!found) return undefined;
    const selected = new Map<string, ConfigChannel>();
    for (const channel of found) {
      for (const label of channel.labels ?? []) {
        if (
          PUBKEY.test(label) &&
          !selected.has(label) &&
          isConfig(channel, owner, "agent-config", label)
        )
          selected.set(label, view(channel));
      }
    }
    return selected;
  }

  /** Find, and create only when a complete lookup found none. Concurrent
   * creators each make one; every client then selects the oldest. */
  async function ensure(
    family: ChannelFamily,
    subject: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<ConfigChannel> {
    const existing = await find(family, subject, signal);
    if (existing) return existing;
    await session.channelCreation.create({
      name,
      visibility: "private",
      labels: [family, subject],
      system: true,
    });
    const selected = await find(family, subject, signal);
    if (!selected) throw new Error("The new config channel isn't readable yet");
    return selected;
  }

  const archive = (channel: string, signal?: AbortSignal) => {
    if (!session.channelLifecycle.available)
      throw new Error("Channel archive is unavailable");
    return session.channelLifecycle.run("archive", channel, signal);
  };

  /** One member change through session administration, decided from a fresh
   * roster read: `decide` gets the key's verified role and returns the change,
   * or nothing when the roster already shows the result. */
  async function administer(
    channel: string,
    pubkey: string,
    decide: (
      role: MemberRole | undefined,
    ) => Omit<MemberChange, "pubkey"> | undefined,
  ): Promise<MemberResult> {
    return administerMember(
      session.memberAdministration,
      channel,
      pubkey,
      decide,
    );
  }

  /** Whether a read made now shows `pubkey` with the ordinary role an add
   * requests. A skipped read (another operation is running) or a failed one
   * leaves an older roster, which proves nothing. */
  async function member(channel: string, pubkey: string) {
    const admin = session.memberAdministration;
    const before = admin.snapshot(channel);
    await admin.refresh(channel);
    const read = admin.snapshot(channel);
    return (
      read !== before &&
      read.status === "ready" &&
      read.authority.system &&
      memberChangeConfirmed(read.authority, owner, {
        pubkey,
        expectedRole: "none",
        role: "member",
      })
    );
  }

  async function owns(pubkey: string, signal?: AbortSignal) {
    const [profile, ...extra] = await relay.read(
      [{ kinds: [0], authors: [pubkey], limit: 1, consistency: "strong" }],
      { signal },
    );
    if (extra.length || profile?.kind !== 0 || profile.pubkey !== pubkey)
      return false;
    return (await attestedOwner(profile)) === owner;
  }

  /** Which of `pubkeys` have a newest strong profile carrying this owner's
   * NIP-OA proof, in one strong read per 499 keys (leaving +1 for overflow). */
  async function ownsAll(
    pubkeys: readonly string[],
    signal?: AbortSignal,
  ): Promise<ReadonlySet<string>> {
    const unique = [...new Set(pubkeys)];
    const verified = new Set<string>();
    const CHUNK = 499;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const chunk = unique.slice(i, i + CHUNK);
      const events = await relay.read(
        [
          {
            kinds: [0],
            authors: chunk,
            limit: chunk.length + 1,
            consistency: "strong",
          },
        ],
        { signal },
      );
      if (events.length > chunk.length) {
        for (const pk of chunk) if (await owns(pk, signal)) verified.add(pk);
        continue;
      }
      const byPubkey = new Map<string, RelayEvent>();
      const ambiguous = new Set<string>();
      for (const event of events) {
        if (event.kind !== 0 || !chunk.includes(event.pubkey)) continue;
        if (byPubkey.has(event.pubkey)) ambiguous.add(event.pubkey);
        else byPubkey.set(event.pubkey, event);
      }
      await Promise.all(
        [...byPubkey.entries()].map(async ([pk, profile]) => {
          if (ambiguous.has(pk)) return;
          if ((await attestedOwner(profile)) === owner) verified.add(pk);
        }),
      );
    }
    return verified;
  }

  return {
    find,
    teams,
    agents,
    /** Whether `pubkey`'s newest profile carries this owner's NIP-OA proof. */
    owns,
    ownsAll,
    ensure,
    archive,
    /** Whether the relay's strong, relay-signed metadata shows the channel
     * archived. Anything but exactly one such answer throws; cached metadata
     * never stands in for it. */
    async archived(channel: string, signal?: AbortSignal) {
      const events = await relay.read(
        [
          {
            kinds: [39000],
            authors: [relay.relayAuthor],
            "#d": [channel],
            limit: 1,
            consistency: "strong",
          },
        ],
        { signal },
      );
      const [metadata] = events;
      if (
        events.length !== 1 ||
        metadata?.kind !== 39000 ||
        metadata.pubkey !== relay.relayAuthor ||
        !metadata.tags.some(([key, value]) => key === "d" && value === channel)
      )
        throw new Error("Config channel metadata is unavailable");
      return metadata.tags.some(
        ([key, value]) => key === "archived" && value === "true",
      );
    },
    /** Adds `pubkey` as a member of a system config channel it isn't in.
     * Only an agent whose newest profile carries one NIP-OA `auth` tag signed
     * by this owner is added; a local row is no proof of ownership. */
    async addMember(
      channel: string,
      pubkey: string,
      signal?: AbortSignal,
    ): Promise<MemberResult> {
      if (!(await owns(pubkey, signal)))
        return { status: "failed", error: "Not an agent you own" };
      const result = await administer(channel, pubkey, (role) =>
        role ? undefined : { expectedRole: "none", role: "member" },
      );
      // Another device may have added the agent first: its add can land just
      // after this one's readback, or before this one's send. Only fresh
      // reads settle that; a second add is never sent.
      const delays =
        result.status === "uncertain"
          ? MEMBER_RECHECK_DELAYS
          : result.status === "failed"
            ? [0]
            : [];
      if (!delays.length || signal?.aborted) return result;
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), MEMBER_RECHECK_LIMIT);
      const stop = signal
        ? AbortSignal.any([signal, deadline.signal])
        : deadline.signal;
      try {
        for (const delay of delays) {
          if (!(await until(wait(delay), stop))) break;
          if (await until(member(channel, pubkey), stop))
            return { status: "confirmed" };
        }
      } finally {
        clearTimeout(timer);
      }
      return result;
    },
    /** Removes `pubkey` with whatever role a fresh roster read verifies. */
    removeMember: (channel: string, pubkey: string) =>
      administer(channel, pubkey, (role) =>
        role ? { expectedRole: role, role: "remove" } : undefined,
      ),
  };
}
/** Rechecks after an uncertain add, and their bound with the reads included. */
const MEMBER_RECHECK_DELAYS = [500, 1000, 2000, 4000];
const MEMBER_RECHECK_LIMIT = 10_000;

const wait = (ms: number) =>
  new Promise<true>((resolve) => setTimeout(resolve, ms, true));

/** `work`'s answer, or false once `stop` aborts first. */
function until(work: Promise<boolean>, stop: AbortSignal) {
  if (stop.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve, reject) => {
    const abort = () => resolve(false);
    stop.addEventListener("abort", abort, { once: true });
    work
      .then(resolve, reject)
      .finally(() => stop.removeEventListener("abort", abort));
  });
}

export type ConfigChannels = ReturnType<typeof createConfigChannels>;

const view = (channel: ChannelSummary): ConfigChannel => ({
  id: channel.id,
  archived: !!channel.archived,
  members: channel.members,
  ...(channel.cached ? { cached: true as const } : {}),
});
