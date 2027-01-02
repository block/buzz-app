// Stop from the owner's desktop for agents a headless host runs: the same
// checks the desktop's native control commands make (NIP-AO).
import { nip19 } from "nostr-tools";
import { decrypt, encrypt, getConversationKey } from "nostr-tools/nip44";
import { hexToBytes } from "nostr-tools/utils";
import { communityDestination } from "../features/communities/destination";
import type {
  ControlAnswer,
  ControlRequest,
} from "../features/agents/remote-stop";
import { eventDto, type RelayEvent } from "../features/relay/events";
import { agentSigner } from "./agent-signer";
import type { HostedAgent } from "./native";
import { postEvent } from "./profiles";

const KIND = 24200;
const FRESH_SECS = 300;
const SEEN_LIMIT = 1024;

const invalid = () => new Error("Invalid control frame");
/** A channel ID as live routes accept it. */
const channelId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const hex64 = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const exact = (event: RelayEvent, name: string, value: string) => {
  const found = event.tags.filter((tag) => tag[0] === name);
  return found.length === 1 && found[0]?.length === 2 && found[0][1] === value;
};

/** An agent's secret key, stored as hex or `nsec`. */
export const secretOf = (key: string) =>
  key.startsWith("nsec1")
    ? (nip19.decode(key as `nsec1${string}`).data as Uint8Array)
    : hexToBytes(key);

/** Frames already acted on within the freshness window. When full of fresh
 * frames it refuses new ones rather than forget one that could replay. */
class SeenFrames {
  #ids = new Map<string, number>();
  constructor(private readonly limit: number) {}
  admit(id: string, at: number, now: number) {
    for (const [seen, when] of this.#ids) {
      if (when + FRESH_SECS >= now) break;
      this.#ids.delete(seen);
    }
    if (this.#ids.has(id) || this.#ids.size >= this.limit) return false;
    this.#ids.set(id, at);
    return true;
  }
}

/** Decodes the owner's stop requests to `agents` and answers them as the
 * agent, posting the ephemeral answer over HTTP so it carries no `auth` tag. */
export function hostControl(
  agents: () => readonly HostedAgent[],
  fetcher: typeof fetch = fetch,
  now: () => number = () => Math.floor(Date.now() / 1000),
  limit = SEEN_LIMIT,
) {
  const seen = new SeenFrames(limit);
  const find = (pubkey: string) => {
    const agent = agents().find((item) => item.pubkey === pubkey);
    const owner = agent?.auth[1];
    if (!agent || !hex64(owner)) throw invalid();
    return { agent, owner, secret: secretOf(agent.key) };
  };
  return {
    async decodeControl(
      member: Readonly<{ pubkey: string }>,
      event: RelayEvent,
    ): Promise<ControlRequest> {
      const at = now();
      const { agent, owner, secret } = find(member.pubkey);
      const pubkey = agent.pubkey;
      // A fresh copy, so no cached verification from earlier carries over.
      try {
        eventDto(event);
      } catch {
        throw invalid();
      }
      if (
        event.kind !== KIND ||
        event.pubkey !== owner ||
        pubkey === owner ||
        !exact(event, "p", pubkey) ||
        !exact(event, "agent", pubkey) ||
        !exact(event, "frame", "control") ||
        event.created_at > at + FRESH_SECS ||
        at - event.created_at > FRESH_SECS ||
        event.content.length < 132 ||
        event.content.length > 87472
      )
        throw invalid();
      let body: Record<string, unknown>;
      try {
        const text = decrypt(event.content, getConversationKey(secret, owner));
        if (new TextEncoder().encode(text).length > 4096) throw invalid();
        body = JSON.parse(text);
      } catch {
        throw invalid();
      }
      const { channelId: channel, requestId, type, threadRootId } = body ?? {};
      if (!channelId(channel) || !channelId(requestId)) throw invalid();
      if (type === "cancel_thread_turn" && !hex64(threadRootId))
        throw invalid();
      if (type !== "cancel_turn" && type !== "cancel_thread_turn")
        throw new Error("Unsupported control request");
      if (!seen.admit(event.id, event.created_at, at))
        throw new Error("Control frame already handled");
      return {
        eventId: event.id,
        agent: pubkey,
        request:
          type === "cancel_turn"
            ? { type, channelId: channel, requestId }
            : {
                type,
                channelId: channel,
                requestId,
                threadRootId: threadRootId as string,
              },
      };
    },
    async answerControl(
      member: Readonly<{ pubkey: string }>,
      answer: ControlAnswer,
    ) {
      const { agent, owner, secret } = find(member.pubkey);
      if (
        answer.agent !== agent.pubkey ||
        !channelId(answer.channelId) ||
        !channelId(answer.requestId) ||
        (answer.status === "ambiguous_target" && answer.type !== "cancel_turn")
      )
        throw new Error("Invalid control answer");
      const content = encrypt(
        JSON.stringify({
          kind: "control_result",
          channelId: answer.channelId,
          payload: {
            type: answer.type,
            status: answer.status,
            requestId: answer.requestId,
          },
        }),
        getConversationKey(secret, owner),
      );
      await postEvent(
        agentSigner(secret, agent.auth, fetcher),
        communityDestination(agent.relay).url,
        {
          kind: KIND,
          content,
          created_at: now(),
          tags: [
            ["p", owner],
            ["agent", agent.pubkey],
            ["frame", "telemetry"],
          ],
        },
      );
    },
  };
}
