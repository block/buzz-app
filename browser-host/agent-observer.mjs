import { getPublicKey, nip44 } from "nostr-tools";
import { eventDto, hasEventProof } from "../src/features/relay/events.ts";
import {
  OBSERVER_KIND,
  observerFrame,
} from "../src/features/agents/observer.ts";

const MAX_CONVERSATION_KEYS = 1024;

function validatedEnvelope(input, viewer, history) {
  const event = hasEventProof(input) ? input : eventDto(input);
  const exact = (name, value) => {
    const tags = event.tags.filter((tag) => tag[0] === name);
    return tags.length === 1 && tags[0].length === 2 && tags[0][1] === value;
  };
  if (
    ![OBSERVER_KIND, 44200].includes(event.kind) ||
    !exact("p", viewer) ||
    !exact("agent", event.pubkey) ||
    (event.kind === OBSERVER_KIND && !exact("frame", "telemetry")) ||
    event.content.length < 132 ||
    event.content.length > 87472 ||
    event.created_at > Math.floor(Date.now() / 1000) + 300 ||
    Date.now() - event.created_at * 1000 >
      (history ? 90 * 24 * 60 * 60 * 1000 : 300_000)
  )
    throw new Error("Invalid observer envelope");
  return event;
}

/** Purpose-bound, synchronous decode in the existing key-owning host only.
 * Relay admission establishes the agent/owner relationship; tags alone do not. */
export function decodeAgentArchive(input, secret, viewer, history = false) {
  if (getPublicKey(secret) !== viewer)
    throw new Error("Observer viewer changed");
  const event = validatedEnvelope(input, viewer, history);
  const key = nip44.v2.utils.getConversationKey(secret, event.pubkey);
  try {
    return observerFrame({
      id: event.id,
      agent: event.pubkey,
      createdAt: event.created_at,
      plaintext: nip44.v2.decrypt(event.content, key),
    });
  } finally {
    key.fill(0);
  }
}

/** Stateful purpose-bound observer decoder bound to one broker identity.
 * Caches derived NIP-44 conversation keys in a bounded LRU (zeroed on eviction/clear). */
export function createAgentObserverDecoder(secret, viewer) {
  if (getPublicKey(secret) !== viewer)
    throw new Error("Observer viewer changed");
  const keys = new Map();
  let cleared = false;
  const conversationKey = (pubkey) => {
    const cached = keys.get(pubkey);
    if (cached) {
      keys.delete(pubkey);
      keys.set(pubkey, cached);
      return cached;
    }
    const derived = nip44.v2.utils.getConversationKey(secret, pubkey);
    if (keys.size >= MAX_CONVERSATION_KEYS) {
      const oldest = keys.keys().next().value;
      if (oldest !== undefined) {
        keys.get(oldest)?.fill(0);
        keys.delete(oldest);
      }
    }
    keys.set(pubkey, derived);
    return derived;
  };
  return {
    decode(input) {
      if (cleared) throw new Error("Observer decoder closed");
      if (input?.kind !== OBSERVER_KIND)
        throw new Error("Invalid observer envelope");
      const event = validatedEnvelope(input, viewer, false);
      return observerFrame({
        id: event.id,
        agent: event.pubkey,
        createdAt: event.created_at,
        plaintext: nip44.v2.decrypt(
          event.content,
          conversationKey(event.pubkey),
        ),
      });
    },
    clear() {
      cleared = true;
      for (const derived of keys.values()) derived.fill(0);
      keys.clear();
    },
  };
}
