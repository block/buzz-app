// Reading on from where an earlier read of a harness's transcript stopped.
// Harnesses append to their JSON Lines transcripts, so a usage read that kept
// what the lines up to some point said reads only the bytes after it. A file
// whose kept bytes changed was rewritten, and is read whole again.

/** Bytes kept from a file's start and from just before where a read stopped:
 * a later read that finds both unchanged takes the file as only appended to. */
const MARK = 4096;
/** Bytes per page read on. */
const PAGE = 8 << 20;

/** Where a read stopped: `state` is what the whole lines up to `end` said. */
export type Tail<S> = Readonly<{
  head: Uint8Array;
  end: number;
  mark: Uint8Array;
  state: S;
}>;

/** A read of the whole file `bytes` from `state`, before any line. */
const fromStart = <S>(bytes: Uint8Array, state: S): Tail<S> => ({
  head: bytes.slice(0, MARK),
  end: 0,
  mark: new Uint8Array(),
  state,
});

/** Text of bytes starting `at` in their file: only the file's start has a
 * byte order mark to drop, as decoding the whole file would. */
const decode = (bytes: Uint8Array, at: number) =>
  new TextDecoder("utf-8", { ignoreBOM: at > 0 }).decode(bytes);
const same = (bytes: Uint8Array, kept: Uint8Array) =>
  bytes.length === kept.length &&
  bytes.every((byte, index) => byte === kept[index]);

/** What a file says whose bytes from `tail`'s mark on are `bytes`, read on
 * from `tail` with `readOn`, and the tail to read on from next time. A partial
 * last line is still being written: it is read now, as a whole read would,
 * and again next time. `readOn` must leave the state it is given as it is. */
function carryOn<S>(
  tail: Tail<S>,
  bytes: Uint8Array,
  readOn: (state: S, text: string) => S,
) {
  const base = tail.end - tail.mark.length;
  const end = Math.max(tail.mark.length, bytes.lastIndexOf(10) + 1);
  const state = readOn(
    tail.state,
    decode(bytes.subarray(tail.mark.length, end), tail.end),
  );
  const next: Tail<S> = {
    head: tail.head,
    end: base + end,
    mark: bytes.slice(Math.max(0, end - MARK), end),
    state,
  };
  const rest = decode(bytes.subarray(end), base + end);
  return { state: rest.trim() ? readOn(state, rest) : state, tail: next };
}

/** A file read on or whole: `readPage` reads bytes `start` to `end`, fewer at
 * its end, and `readWhole` all of it, refusing one over `limit` bytes. What
 * its lines say starts as `unread`, and `readOn` reads on from a state,
 * leaving it as it is. */
export type GrowingFile<S> = Readonly<{
  readPage: (start: number, end: number) => Promise<Uint8Array>;
  readWhole: () => Promise<Uint8Array>;
  limit: number;
  unread: S;
  readOn: (state: S, text: string) => S;
}>;

/** What `file` says: read on from where its last read stopped, kept in
 * `stops` under `key`, when it only grew since; otherwise read whole. */
export async function readGrowing<S>(
  stops: Map<string, Tail<S>>,
  key: string,
  file: GrowingFile<S>,
) {
  const tail = stops.get(key);
  const grown =
    tail &&
    (await grownSince(file.readPage, tail, file.limit).catch(() => undefined));
  stops.delete(key);
  const bytes = grown ?? (await file.readWhole());
  const read = carryOn(
    grown && tail ? tail : fromStart(bytes, file.unread),
    bytes,
    file.readOn,
  );
  stops.set(key, read.tail);
  return read.state;
}

/** The file's bytes from `tail`'s mark on, read with `readPage`, when it only
 * grew since `tail` and is at most `limit` bytes; otherwise undefined. */
async function grownSince<S>(
  readPage: (start: number, end: number) => Promise<Uint8Array>,
  tail: Tail<S>,
  limit: number,
) {
  if (!same(await readPage(0, tail.head.length), tail.head)) return undefined;
  const start = tail.end - tail.mark.length;
  const pages: Uint8Array[] = [];
  let at = start;
  for (let full = true; full; ) {
    const page = await readPage(at, at + PAGE);
    pages.push(page);
    at += page.length;
    if (at > limit) return undefined;
    full = page.length === PAGE;
  }
  const bytes = new Uint8Array(at - start);
  pages.reduce((offset, page) => {
    bytes.set(page, offset);
    return offset + page.length;
  }, 0);
  return same(bytes.subarray(0, tail.mark.length), tail.mark)
    ? bytes
    : undefined;
}
