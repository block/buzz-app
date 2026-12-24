import { finalizeEvent, getPublicKey, nip44 } from "nostr-tools";
import { eventDto } from "../src/features/relay/events.ts";
import {
  isSidebarCoordinate,
  validActiveWindow,
  validWorkspaceSectionOrder,
} from "../src/features/relay/sidebar-preferences.ts";
import { isSidebarSortMode } from "../src/features/relay/sidebar-sort.ts";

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
const HEX16 = /^[0-9a-f]{16}$/;
const TEMPLATE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const BASE64_NO_PAD = /^[A-Za-z0-9+/]*$/;

const plainObject = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value, max) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;

function validCompactWorkspaceId(row) {
  if (typeof row !== "string") return false;
  if (row.startsWith("~~")) return row.length - 2 < 256;
  if (row.startsWith("~")) {
    const packed = row.slice(1);
    if (packed.length !== 43 || !BASE64_NO_PAD.test(packed)) return false;
    const bytes = Buffer.from(packed, "base64");
    return (
      bytes.length === 32 &&
      bytes.toString("base64").replace(/=+$/, "") === packed
    );
  }
  return row !== "__proto__" && text(row, 256) && !HEX64.test(row);
}

function validPluginSortMode(value) {
  return (
    typeof value === "string" &&
    value.startsWith("plugin:") &&
    isSidebarSortMode(value)
  );
}

function validRegister(value, validValue) {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    Number.isSafeInteger(value[0]) &&
    value[0] >= 0 &&
    typeof value[1] === "string" &&
    HEX16.test(value[1]) &&
    validValue(value[2])
  );
}

function validMetaMap(value, maxKey, validEntry) {
  if (value === undefined) return true;
  if (!plainObject(value)) return false;
  return Object.entries(value).every(
    ([key, entry]) =>
      key !== "__proto__" && text(key, maxKey) && validEntry(entry),
  );
}

function validateSidebarMeta(coordinate, value, pluginSort) {
  const invalid = () => new Error("Invalid sidebar metadata");
  if (!plainObject(value)) throw invalid();
  const allowed =
    coordinate === "channel-sections" ? ["v", "s", "a"] : ["v", "g"];
  if (value.v !== 1 || Object.keys(value).some((key) => !allowed.includes(key)))
    throw invalid();
  const valid =
    coordinate === "channel-sort" || coordinate === "channel-filter"
      ? validMetaMap(value.g, 264, (entry) =>
          validRegister(entry, (v) =>
            pluginSort
              ? validPluginSortMode(v)
              : v === null ||
                (coordinate === "channel-filter"
                  ? v === "unreads" || v === "active"
                  : v === "alpha" || v === "recent"),
          ),
        )
      : validMetaMap(value.a, 256, (entry) =>
          validRegister(entry, (v) => v === null || text(v, 256)),
        ) &&
        validMetaMap(value.s, 256, (fields) => {
          if (!plainObject(fields)) return false;
          return Object.entries(fields).every(([field, entry]) =>
            validRegister(entry, (v) => {
              if (field === "name") return text(v, 256);
              if (field === "icon") return v === null || text(v, 128);
              if (field === "live") return typeof v === "boolean";
              if (field === "order") return Number.isSafeInteger(v);
              return false;
            }),
          );
        });
  if (!valid) throw invalid();
}

function projectSidebarMeta(coordinate, meta) {
  if (coordinate === "channel-sort" || coordinate === "channel-filter") {
    const groups = {};
    for (const [key, reg] of Object.entries(meta.g ?? {})) {
      if (reg[2] !== null) groups[key] = reg[2];
    }
    return { groups };
  }
  const sections = Object.entries(meta.s ?? {})
    .filter(
      ([, node]) =>
        node.live?.[2] === true && typeof node.name?.[2] === "string",
    )
    .map(([id, node]) => ({
      id,
      name: node.name[2],
      order: typeof node.order?.[2] === "number" ? node.order[2] : 0,
      ...(typeof node.icon?.[2] === "string" ? { icon: node.icon[2] } : {}),
    }))
    .sort(
      (a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .map((section, order) => ({ ...section, order }));
  const liveIds = new Set(sections.map((section) => section.id));
  const assignments = {};
  for (const [key, reg] of Object.entries(meta.a ?? {})) {
    if (typeof reg[2] === "string" && liveIds.has(reg[2]))
      assignments[key] = reg[2];
  }
  return { sections, assignments };
}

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
 * Mirrors `validate_sidebar_payload` in `src-tauri/src/identity.rs`. */
export function validateSidebarPayload(coordinate, value) {
  const invalid = () => new Error("Invalid sidebar payload");
  if (!isSidebarCoordinate(coordinate))
    throw new Error("Invalid sidebar coordinate");
  if (!plainObject(value) || value.version !== 1) throw invalid();

  const workspaceChoices =
    coordinate === "channel-workspace-sort" ||
    coordinate === "channel-workspace-filter";
  const choiceLimit = workspaceChoices ? 205 : 104;
  const canonical =
    coordinate === "channel-workspace-sort"
      ? "channel-sort"
      : coordinate === "channel-workspace-filter"
        ? "channel-filter"
        : coordinate;

  if (canonical === "channel-sections" || canonical === "channel-workspaces") {
    const workspaces = canonical === "channel-workspaces";
    const sectionLimit = workspaces ? 200 : 100;
    const assignmentLimit = workspaces ? 2000 : 1000;
    if (!Array.isArray(value.sections) || value.sections.length > sectionLimit)
      throw invalid();

    if (workspaces) {
      if (Object.keys(value).some((key) => !WORKSPACE_KEYS.has(key)))
        throw invalid();
      if (!validWorkspaceSectionOrder(value.sectionOrder)) throw invalid();
      for (const key of ["removedSections", "unfiled"]) {
        if (Object.hasOwn(value, key)) {
          const list = value[key];
          if (!Array.isArray(list)) throw invalid();
          const unique = new Set();
          for (const id of list) {
            if (!text(id, 256) || id === "__proto__" || unique.has(id))
              throw invalid();
            unique.add(id);
          }
        }
      }
      if (Object.hasOwn(value, "legacyImportClosed")) {
        if (
          value.legacyImportClosed !== true ||
          ["removedSections", "unfiled", "packedUnfiled", "unifiedOnly"].some(
            (key) => Object.hasOwn(value, key),
          )
        )
          throw invalid();
      }
      if (Object.hasOwn(value, "packedUnfiled")) {
        if (
          !Object.hasOwn(value, "filings") ||
          Object.hasOwn(value, "unfiled") ||
          !Array.isArray(value.packedUnfiled)
        )
          throw invalid();
        const unique = new Set();
        for (const id of value.packedUnfiled) {
          if (!validCompactWorkspaceId(id) || unique.has(id)) throw invalid();
          unique.add(id);
        }
      }
      if (Object.hasOwn(value, "legacyTemplates")) {
        if (!plainObject(value.legacyTemplates)) throw invalid();
        const entries = Object.entries(value.legacyTemplates);
        if (
          entries.length > sectionLimit ||
          entries.some(
            ([id, template]) =>
              !text(id, 256) ||
              typeof template !== "string" ||
              !TEMPLATE_ID.test(template),
          )
        )
          throw invalid();
      }
    }

    const ids = new Set();
    for (const section of value.sections) {
      if (
        !plainObject(section) ||
        !text(section.id, 256) ||
        ids.has(section.id) ||
        !text(section.name, 256) ||
        typeof section.order !== "number" ||
        !Number.isFinite(section.order) ||
        (Object.hasOwn(section, "icon") && !text(section.icon, 128))
      )
        throw invalid();
      ids.add(section.id);
    }

    let assignmentCount;
    if (workspaces && Object.hasOwn(value, "filings")) {
      if (Object.hasOwn(value, "assignments") || !plainObject(value.filings))
        throw invalid();
      const conversations = new Set();
      for (const [workspace, rows] of Object.entries(value.filings)) {
        if (!Array.isArray(rows) || !rows.length || !ids.has(workspace))
          throw invalid();
        for (const row of rows) {
          if (
            !validCompactWorkspaceId(row) ||
            conversations.has(row) ||
            conversations.size >= assignmentLimit
          )
            throw invalid();
          conversations.add(row);
        }
      }
      assignmentCount = conversations.size;
    } else {
      if (!plainObject(value.assignments)) throw invalid();
      const entries = Object.entries(value.assignments);
      if (
        entries.length > assignmentLimit ||
        entries.some(([id, section]) => !text(id, 256) || !text(section, 256))
      )
        throw invalid();
      assignmentCount = entries.length;
    }

    if (workspaces && Object.hasOwn(value, "unifiedOnly")) {
      const count = value.sections.length + assignmentCount;
      const bits = value.unifiedOnly;
      if (typeof bits !== "string" || !BASE64_NO_PAD.test(bits))
        throw invalid();
      const bytes = Buffer.from(bits, "base64");
      if (
        bytes.toString("base64").replace(/=+$/, "") !== bits ||
        bytes.length !== Math.ceil(count / 8) ||
        (count % 8 !== 0 &&
          bytes.length > 0 &&
          bytes[bytes.length - 1] >> (count % 8) !== 0)
      )
        throw invalid();
    }
  } else if (canonical === "channel-stars" || canonical === "channel-mutes") {
    if (!plainObject(value.channels)) throw invalid();
    const entries = Object.entries(value.channels);
    if (entries.length > 500) throw invalid();
    const field = canonical === "channel-stars" ? "starred" : "muted";
    for (const [id, entry] of entries) {
      if (
        !text(id, 256) ||
        !plainObject(entry) ||
        typeof entry[field] !== "boolean" ||
        typeof entry.updatedAt !== "number" ||
        !Number.isFinite(entry.updatedAt) ||
        entry.updatedAt < 0
      )
        throw invalid();
    }
  } else if (canonical === "channel-sort" || canonical === "channel-filter") {
    if (!plainObject(value.groups)) throw invalid();
    if (canonical === "channel-filter") {
      for (const field of ["activeWindowSeconds", "unreadsWindowSeconds"]) {
        if (!Object.hasOwn(value, field)) continue;
        if (!plainObject(value[field])) throw invalid();
        const entries = Object.entries(value[field]);
        if (
          entries.length > choiceLimit ||
          entries.some(
            ([group, seconds]) =>
              !text(group, 264) || !validActiveWindow(seconds),
          )
        )
          throw invalid();
      }
    }
    const entries = Object.entries(value.groups);
    if (
      entries.length > choiceLimit ||
      entries.some(
        ([group, mode]) =>
          group.length > 264 ||
          typeof mode !== "string" ||
          (canonical === "channel-filter" &&
            mode !== "all" &&
            mode !== "unreads" &&
            mode !== "active"),
      )
    )
      throw invalid();
  } else if (canonical === "main-agent") {
    if (
      Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, "agent") ||
      (value.agent !== null &&
        !(typeof value.agent === "string" && HEX64.test(value.agent)))
    )
      throw invalid();
  } else {
    throw invalid();
  }

  if (
    Object.hasOwn(value, "meta") &&
    (canonical === "channel-sections" ||
      canonical === "channel-sort" ||
      canonical === "channel-filter")
  ) {
    validateSidebarMeta(canonical, value.meta, false);
    const projected = projectSidebarMeta(canonical, value.meta);
    for (const [key, expected] of Object.entries(projected)) {
      if (!deepEqual(value[key], expected))
        throw new Error("Sidebar projection disagrees with metadata");
    }
  }

  if (canonical === "channel-sort" && Object.hasOwn(value, "pluginSort")) {
    if (
      !plainObject(value.pluginSort) ||
      !plainObject(value.pluginSort.g) ||
      Object.keys(value.pluginSort.g).length > choiceLimit
    )
      throw invalid();
    validateSidebarMeta(canonical, value.pluginSort, true);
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
