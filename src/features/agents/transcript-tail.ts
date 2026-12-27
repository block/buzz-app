// Incremental JSONL reads for harness usage. The host verifies the entire
// consumed prefix before returning new bytes, including changes in the middle.
import { bytesToHex } from "@noble/hashes/utils.js";
import type { HostFilePage } from "../host/service";

/** Bytes read at once: a file's text and what is parsed from it are many times
 * what is kept of it, so little of either is held at a time. */
const PAGE = 2 << 20;
/** The most the host reads at once, for a line longer than a page. */
const MAX_PAGE = 32 << 20;
/** The SHA-256 of nothing, which is what comes before a file's first page. */
const EMPTY =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

type Tail<S> = Readonly<{ end: number; hash: string; state: S }>;

export type TranscriptTails<S> = Map<string, { tail?: Tail<S> }>;

type GrowingFile<S> = Readonly<{
  readPage?: (
    start: number,
    end: number,
    hash: string,
  ) => Promise<HostFilePage>;
  readWhole: () => Promise<Uint8Array>;
  limit: number;
  unread: () => S;
  /** The reader owns the complete prefix state. A preview of the unfinished
   * line must leave that state intact. */
  readOn: (state: S, text: string, complete: boolean) => S;
  /** Stops the read between pages. */
  signal?: AbortSignal;
}>;

// Only a BOM at the very beginning of the file is ignored.
const decode = (bytes: Uint8Array, at: number) =>
  new TextDecoder("utf-8", { ignoreBOM: at > 0 }).decode(bytes);

async function hashPrefix(bytes: Uint8Array, end: number) {
  const prefix =
    bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, end)
      : bytes.slice(0, end);
  const hash = await crypto.subtle.digest("SHA-256", prefix);
  return bytesToHex(new Uint8Array(hash));
}

async function readWhole<S>(file: GrowingFile<S>) {
  file.signal?.throwIfAborted();
  const bytes = await file.readWhole();
  const end = bytes.lastIndexOf(10) + 1;
  const state = end
    ? file.readOn(file.unread(), decode(bytes.subarray(0, end), 0), true)
    : file.unread();
  return {
    tail: { end, hash: await hashPrefix(bytes, end), state },
    rest: decode(bytes.subarray(end), end),
  };
}

/** The file's state once read to its end, on from `tail` a page at a time;
 * undefined when it is no longer the file `tail` was read from, or a line is
 * too long for a page. */
async function readPages<S>(file: GrowingFile<S>, tail: Tail<S>) {
  let { end, hash, state } = tail;
  for (let size = PAGE; size <= MAX_PAGE; ) {
    file.signal?.throwIfAborted();
    const read = () => file.readPage?.(end, end + size, hash);
    // A file written to while the host checked it is most often still the
    // same up to here, so that page is read once more.
    const page = await read()
      ?.catch((error: unknown) =>
        /changed during its read/.test(
          error instanceof Error ? error.message : String(error),
        )
          ? read()
          : undefined,
      )
      .catch(() => undefined);
    if (!page?.prefixSha256 || page.size > file.limit) return undefined;
    const lines = page.bytes.lastIndexOf(10) + 1;
    if (lines)
      state = file.readOn(
        state,
        decode(page.bytes.subarray(0, lines), end),
        true,
      );
    const last = end + page.bytes.length >= page.size;
    end += lines;
    hash = page.prefixSha256;
    if (last)
      return {
        tail: { end, hash, state },
        rest: decode(page.bytes.subarray(lines), end),
      };
    size = lines ? PAGE : size * 2;
  }
  return undefined;
}

export async function readGrowing<S>(
  stops: TranscriptTails<S>,
  key: string,
  file: GrowingFile<S>,
) {
  const kept = stops.get(key)?.tail;
  const entry: { tail?: Tail<S> } = {};
  stops.set(key, entry);
  const start = () => ({ end: 0, hash: EMPTY, state: file.unread() });
  try {
    const read =
      (kept && (await readPages(file, kept))) ??
      (await readPages(file, start())) ??
      (await readWhole(file));
    if (file.readPage && stops.get(key) === entry) entry.tail = read.tail;
    const { state } = read.tail;
    return read.rest.trim() ? file.readOn(state, read.rest, false) : state;
  } finally {
    if (!entry.tail && stops.get(key) === entry) stops.delete(key);
  }
}
