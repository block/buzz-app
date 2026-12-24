import { finalizeEvent, getPublicKey, nip44 } from "nostr-tools";
import { eventDto } from "../src/features/relay/events.ts";
import {
  isSidebarCoordinate,
  projectSidebarPreferences,
} from "../src/features/relay/sidebar-preferences.ts";
import { projectSidebarRecord } from "../src/features/relay/sidebar-registers.ts";

export const SIDEBAR_REQUEST_BYTES = 960 * 1024; // Five bounded encrypted coordinates.
export const SIDEBAR_PLAINTEXT_BYTES = 128 * 1024;
export const SIDEBAR_EVENT_BYTES = 192 * 1024; // Bounded extended-length NIP-44 record.
export const SIDEBAR_UPLOAD_SLOTS = 2;
export const SIDEBAR_UPLOAD_MS = 10_000;

const WORKSPACE_KEYS = new Set([
  "version",
  "sections",
  "assignments",
  "filings",
  "sectionOrder",
  "legacyTemplates",
  "removedSections",
  "unfiled",
  "packedUnfiled",
  "unifiedOnly",
  "legacyImportClosed",
]);
const HEX64 = /^[0-9a-f]{64}$/;

const plainObject = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => deepEqual(item, b[index]))
    );
  }
  if (typeof a !== "object") return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return (
    keysA.length === keysB.length &&
    keysA.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
  );
}

/** Reject renderer-supplied arbitrary ciphertext/plaintext at the purpose-bound signer.
 * Delegates schema rules to the shared sidebar projections, mirroring `validate_sidebar_payload`
 * in `src-tauri/src/identity.rs`. */
export function validateSidebarPayload(coordinate, value) {
  const invalid = () => new Error("Invalid sidebar payload");
  if (!isSidebarCoordinate(coordinate))
    throw new Error("Invalid sidebar coordinate");
  if (!plainObject(value) || value.version !== 1) throw invalid();

  if (coordinate === "main-agent") {
    if (
      Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, "agent") ||
      (value.agent !== null &&
        !(typeof value.agent === "string" && HEX64.test(value.agent)))
    )
      throw invalid();
    return;
  }

  const workspace =
    coordinate === "channel-workspaces" ||
    coordinate === "channel-workspace-sort" ||
    coordinate === "channel-workspace-filter";
  const canonical =
    coordinate === "channel-workspace-sort"
      ? "channel-sort"
      : coordinate === "channel-workspace-filter"
        ? "channel-filter"
        : coordinate;

  if (
    canonical === "channel-workspaces" &&
    Object.keys(value).some((key) => !WORKSPACE_KEYS.has(key))
  )
    throw invalid();

  if (
    Object.hasOwn(value, "meta") &&
    (canonical === "channel-sections" ||
      canonical === "channel-sort" ||
      canonical === "channel-filter")
  ) {
    const projected = projectSidebarRecord(canonical, value, true);
    const keys =
      canonical === "channel-sections"
        ? ["sections", "assignments"]
        : ["groups"];
    for (const key of keys) {
      if (!deepEqual(value[key], projected[key]))
        throw new Error("Sidebar projection disagrees with metadata");
    }
  }

  if (canonical === "channel-sections" || canonical === "channel-workspaces") {
    projectSidebarPreferences(
      value,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      workspace,
    );
  } else if (canonical === "channel-stars") {
    projectSidebarPreferences(undefined, value);
  } else if (canonical === "channel-mutes") {
    projectSidebarPreferences(undefined, undefined, value);
  } else if (canonical === "channel-sort") {
    // Shared projection ignores unrecognized modes for forward-compatibility;
    // the signer still requires string values and bounded group keys.
    if (
      !plainObject(value.groups) ||
      Object.entries(value.groups).some(
        ([group, mode]) => group.length > 264 || typeof mode !== "string",
      )
    )
      throw invalid();
    projectSidebarPreferences(
      undefined,
      undefined,
      undefined,
      value,
      undefined,
      undefined,
      workspace,
    );
  } else if (canonical === "channel-filter") {
    projectSidebarPreferences(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      value,
      workspace,
    );
  } else {
    throw invalid();
  }
}

export function isSidebarEvent(event) {
  return (
    event?.kind === 30078 &&
    Array.isArray(event.tags) &&
    event.tags.some(
      (tag) =>
        Array.isArray(tag) && tag[0] === "d" && isSidebarCoordinate(tag[1]),
    )
  );
}

/** Only verified, self-authored sidebar coordinates may cross the decrypt boundary. */
export function decodeSidebar(events, secret) {
  if (
    !Array.isArray(events) ||
    events.length > 5 ||
    Buffer.byteLength(JSON.stringify(events)) > SIDEBAR_REQUEST_BYTES
  )
    throw new Error("Invalid sidebar records");
  const viewer = getPublicKey(secret);
  const key = nip44.v2.utils.getConversationKey(secret, viewer);
  try {
    const decoded = {};
    for (const raw of events) {
      const event = eventDto(raw);
      const dTags = event.tags.filter((tag) => tag[0] === "d");
      const coordinate = dTags[0]?.[1];
      if (
        event.kind !== 30078 ||
        event.pubkey !== viewer ||
        dTags.length !== 1 ||
        !isSidebarCoordinate(coordinate) ||
        Object.hasOwn(decoded, coordinate)
      )
        throw new Error("Invalid sidebar record");
      const plaintext = nip44.v2.decrypt(event.content, key);
      if (Buffer.byteLength(plaintext) > SIDEBAR_PLAINTEXT_BYTES)
        throw new Error("Sidebar plaintext budget exceeded");
      decoded[coordinate] = JSON.parse(plaintext);
    }
    return decoded;
  } finally {
    key.fill(0);
  }
}

/** Sign only self-encrypted kind-30078 sidebar data; never expose a general NIP-44 primitive. */
export function signSidebar(raw, secret) {
  if (
    !plainObject(raw) ||
    Object.keys(raw).some(
      (key) => !["coordinate", "payload", "createdAt"].includes(key),
    ) ||
    !isSidebarCoordinate(raw.coordinate) ||
    !Number.isSafeInteger(raw.createdAt) ||
    raw.createdAt < 0
  )
    throw new Error("Invalid sidebar signing intent");
  validateSidebarPayload(raw.coordinate, raw.payload);
  const plaintext = JSON.stringify(raw.payload);
  if (Buffer.byteLength(plaintext) > SIDEBAR_PLAINTEXT_BYTES)
    throw new Error("Sidebar plaintext budget exceeded");
  const key = nip44.v2.utils.getConversationKey(secret, getPublicKey(secret));
  let content;
  try {
    content = nip44.v2.encrypt(plaintext, key);
  } finally {
    key.fill(0);
  }
  const event = finalizeEvent(
    {
      kind: 30078,
      created_at: raw.createdAt,
      content,
      tags: [
        ["d", raw.coordinate],
        ["t", raw.coordinate],
      ],
    },
    secret,
  );
  if (Buffer.byteLength(JSON.stringify(event)) > SIDEBAR_EVENT_BYTES)
    throw new Error("Sidebar event budget exceeded");
  return event;
}

/** Admit for publication only a record shaped exactly like `signSidebar` output. */
export function admitSidebar(event, secret) {
  if (Buffer.byteLength(JSON.stringify(event)) > SIDEBAR_EVENT_BYTES)
    throw new Error("Invalid sidebar record");
  const decoded = decodeSidebar([event], secret);
  const entries = Object.entries(decoded);
  if (entries.length !== 1) throw new Error("Invalid sidebar record");
  const [coordinate, payload] = entries[0];
  if (
    !Array.isArray(event.tags) ||
    event.tags.length !== 2 ||
    !Array.isArray(event.tags[0]) ||
    event.tags[0].length !== 2 ||
    event.tags[0][0] !== "d" ||
    event.tags[0][1] !== coordinate ||
    !Array.isArray(event.tags[1]) ||
    event.tags[1].length !== 2 ||
    event.tags[1][0] !== "t" ||
    event.tags[1][1] !== coordinate
  )
    throw new Error("Invalid sidebar record");
  validateSidebarPayload(coordinate, payload);
  return coordinate;
}
