// Guarded NIP-AE memory writes, shared by every writer of an agent's memory
// so each keeps the same promise: nothing another session wrote since the
// writer read an entry is lost without the writer hearing of it. Callers word
// the outcome for their own reader.
import { abortable } from "../shared/abortable";
import type { Memories } from "./client";

export type MemoryStore = Readonly<{
  /** Entry `slug` and its tombstone; `strong` reads from the writer. */
  memories(slug: string, strong: true): Promise<Memories>;
  /** Writes entry `slug`, newer than `after`; a `null` body deletes it. */
  remember(slug: string, body: string | null, after: number): Promise<void>;
}>;

export type MemoryWrite =
  | Readonly<{
      saved: true;
      version: string;
      /** A read after the write found another session's newer write or
       * deletion of the entry. */
      conflict?: "replaced" | "deleted";
    }>
  | Readonly<{
      saved: false;
      /** `unreadable`: the entry could not be read. `missing`: a replace
       * found no entry. `exists`: a create found one. `changed`: the entry
       * is no longer at the expected version. */
      problem: "unreadable" | "missing" | "exists" | "changed";
    }>;

export type MemoryDelete =
  | Readonly<{ deleted: true }>
  | Readonly<{
      deleted: false;
      /** `core`: NIP-AE has no tombstone for `core`; only a write replaces
       * it. The rest are as for a write. */
      problem: "core" | "unreadable" | "missing" | "changed";
    }>;

/** A failure's message, to go inside a sentence. */
const why = (reason: unknown) =>
  (reason instanceof Error ? reason.message : String(reason)).replace(
    /\.$/,
    "",
  );

/** The read before a write. When it fails nothing has been sent, and the
 * error says so. */
export async function readBefore(
  store: MemoryStore,
  key: string,
  done: "saved" | "deleted",
) {
  try {
    return await store.memories(key, true);
  } catch (reason) {
    // Only a timeout is worth trying again; denial or a lost connection isn't.
    const late = reason instanceof Error && reason.name === "TimeoutError";
    throw new Error(
      `${key} was not ${done}: ${why(reason)}.${late ? " Try again." : ""}`,
      { cause: reason },
    );
  }
}

/** The host starts the error of a write that certainly was not stored with
 * this (`app_agent_remember`). */
const NOT_STORED = "Not stored: ";
/** How long a saved write waits on the read that looks for a conflict. */
const READ_BACK_MS = 10_000;

/** The write itself. A failure may follow the community taking it, so only
 * one the host marks says it was lost. */
async function send(
  store: MemoryStore,
  key: string,
  body: string | null,
  after: number,
) {
  try {
    await store.remember(key, body, after);
  } catch (reason) {
    const done = body === null ? "deleted" : "saved";
    const message = why(reason);
    throw new Error(
      message.startsWith(NOT_STORED)
        ? `${key} was not ${done}: ${message.slice(NOT_STORED.length)}.`
        : `${key} may or may not have been ${done}: ${message}. Read it before you try again.`,
      { cause: reason },
    );
  }
}

/** A memory's version: the start of the SHA-256 of its text. */
export async function memoryVersion(body: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(body),
  );
  return [...new Uint8Array(digest).slice(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Writes entry `key` (a valid NIP-AE slug): creates it when `expected` is
 * absent, otherwise replaces the entry only while it is at that version. */
export async function writeMemory(
  store: MemoryStore,
  key: string,
  body: string,
  expected: string | undefined,
): Promise<MemoryWrite> {
  // A write must be dated after the entry it replaces, so it waits for a
  // read that finds the entry or confirms there is none.
  const { entries, deleted, partial } = await readBefore(store, key, "saved");
  const current = entries.find((entry) => entry.slug === key);
  if (!current && partial) return { saved: false, problem: "unreadable" };
  // Another session of this agent may have written it since this one read
  // it (a session's `core` is a copy from when it started): replacing
  // needs the version it was shown, so nothing it never saw is lost.
  if (!current && expected) return { saved: false, problem: "missing" };
  if (current && !expected) return { saved: false, problem: "exists" };
  if (current && expected !== (await memoryVersion(current.body)))
    return { saved: false, problem: "changed" };
  // Recreating a deleted entry follows its tombstone.
  const tombstone = deleted?.find((entry) => entry.slug === key);
  await send(store, key, body, current?.createdAt ?? tombstone?.createdAt ?? 0);
  const version = await memoryVersion(body);
  // The relay keeps the newest write without checking the version, so only
  // a read shows whether another session's write replaced this one. The
  // read is from the writer, so any head other than this text, even one
  // that restores the text this write replaced, is newer. A read that fails
  // cannot tell.
  const readBack = await abortable(
    store.memories(key, true),
    AbortSignal.timeout(READ_BACK_MS),
  ).catch(() => undefined);
  const now = readBack?.entries.find((entry) => entry.slug === key);
  if (now && now.body !== body)
    return { saved: true, version, conflict: "replaced" };
  const removed = readBack?.deleted?.find((entry) => entry.slug === key);
  if (removed && removed.createdAt !== tombstone?.createdAt)
    return { saved: true, version, conflict: "deleted" };
  return { saved: true, version };
}

/** Deletes `mem/` entry `key` only while it is at version `expected`. */
export async function deleteMemory(
  store: MemoryStore,
  key: string,
  expected: string,
): Promise<MemoryDelete> {
  if (key === "core") return { deleted: false, problem: "core" };
  const { entries, partial } = await readBefore(store, key, "deleted");
  const current = entries.find((entry) => entry.slug === key);
  if (!current && partial) return { deleted: false, problem: "unreadable" };
  if (!current) return { deleted: false, problem: "missing" };
  // As with a write, nothing another session wrote since this one read it
  // is lost.
  if (expected !== (await memoryVersion(current.body)))
    return { deleted: false, problem: "changed" };
  await send(store, key, null, current.createdAt);
  return { deleted: true };
}
