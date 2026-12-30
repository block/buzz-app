import { decode } from "nostr-tools/nip19";
import { ByteLru, PROFILE_CACHE_BASE } from "./budget.ts";

// Collection and rendering share the same public key decoded from a link.
// A null entry remembers a failed checksum.
const profileKeys = new ByteLru<string | null>(PROFILE_CACHE_BASE, 128 * 1024);

// nostr:npub1 plus 52 payload characters and six checksum characters.
const PROFILE_LINK_LENGTH = 69;

/** Public message/composer input must never supply an app-local avatar hint. */
export function profileKey(target: string): string | undefined {
  if (target.length !== PROFILE_LINK_LENGTH) return undefined;
  const cached = profileKeys.get(target);
  if (cached !== undefined) return cached ?? undefined;
  if (!/^nostr:npub1[023456789acdefghjklmnpqrstuvwxyz]+$/.test(target))
    return undefined;
  const key = decodeProfileKey(target);
  profileKeys.set(target, key ?? null);
  return key;
}

function decodeProfileKey(target: string) {
  try {
    const decoded = decode(target.slice(6));
    // nip19 does not check an npub's payload length.
    return decoded.type === "npub" && /^[0-9a-f]{64}$/.test(decoded.data)
      ? decoded.data
      : undefined;
  } catch {
    return undefined;
  }
}

const explicitProfileLinks = /nostr:npub1[023456789acdefghjklmnpqrstuvwxyz]+/g;

/** Profile lookup candidates only. Markdown decides which links render.
 * Decodes at most `maxLinks` different links, valid or not. */
export function* explicitProfileIds(content: string, maxLinks = Infinity) {
  if (content.includes("nostr:npub1")) {
    const seen = new Set<string>();
    for (const [target] of content.matchAll(explicitProfileLinks)) {
      if (target.length !== PROFILE_LINK_LENGTH || seen.has(target)) continue;
      if (seen.size >= maxLinks) return;
      seen.add(target);
      const key = profileKey(target);
      if (key) yield key;
    }
  }
}
