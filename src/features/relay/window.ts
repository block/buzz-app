import { CHANNEL_ROW_KINDS } from "./membership";
import { isObject, objectBody } from "./body";
import { RelayReadTooLarge } from "./errors";
import { hasTag, type ReadFilter, type RelayEvent } from "./events";
import type { ReadOptions, RelayReader } from "./reader";

export type WindowCursor = Readonly<{ createdAt: number; eventId: string }>;
export type WindowPage = Readonly<{
  events: RelayEvent[];
  cursor: WindowCursor | null;
  hasMore: boolean;
}>;
export const WINDOW_PAGE_SIZE = 20;
/** Row kinds a window page reads. Membership notices (40099) are read apart by
 * `noticeFilter`: a page counts every row kind against its limit, so a burst
 * of joins would otherwise fill pages and hold the messages back. */
export const WINDOW_KINDS: readonly number[] = CHANNEL_ROW_KINDS.filter(
  (kind) => kind !== 40099,
);
export const NOTICE_PAGE_SIZE = 500;

/** NIP-CW window request: top-level rows plus aux closure and thread summaries, paged by the relay's composite cursor.
 * A bare (`full: false`) request reads rows only, for a seek's probes, or rows
 * and their summaries with `summaries`. */
export function windowFilter(
  channelId: string,
  cursor: WindowCursor | null,
  limit = WINDOW_PAGE_SIZE,
  full = true,
  summaries = full,
): ReadFilter {
  return {
    kinds: [...WINDOW_KINDS],
    "#h": [channelId],
    limit: Math.max(1, Math.min(200, limit)),
    top_level: true,
    ...(full ? { include_aux: true } : {}),
    ...(summaries ? { include_summaries: true } : {}),
    ...(cursor ? { until: cursor.createdAt, before_id: cursor.eventId } : {}),
  };
}
/** Edits per read in `readWindow`'s fallback: few enough that the largest
 * messages the relay stores still fit one response. */
const EDIT_PAGE = 10;

/** Read a window page. An aux closure holds every edit of every row, each with
 * the whole message again, so one often-edited message can put the page past
 * the response budget. Then read the rows bare, and only their newest edits:
 * the fold shows no other. As in the closure, deletions of those edits and
 * reactions follow: the relay can still return one deleted long ago. */
export async function readWindow(
  source: Pick<RelayReader, "read">,
  filters: readonly [ReadFilter, ...ReadFilter[]],
  options: ReadOptions,
): Promise<readonly RelayEvent[]> {
  const [{ include_aux: aux, ...bare }, ...rest] = filters;
  try {
    return await source.read(filters, options);
  } catch (error) {
    if (!aux || !(error instanceof RelayReadTooLarge)) throw error;
  }
  const events = [...(await source.read([bare, ...rest], options))];
  let ids = events
    .filter((event) => WINDOW_KINDS.includes(event.kind))
    .map((event) => event.id);
  if (!ids.length) return events;
  // By `#e` alone: a deletion need not carry the channel's `h` tag.
  const about = await source.read(
    [{ kinds: [5, 7, 9005], "#e": ids, limit: 500 }],
    options,
  );
  events.push(...about);
  let removable = about.filter((event) => event.kind === 7);
  let before: Pick<ReadFilter, "until" | "before_id"> = {};
  // Newest first, until each row has an edit that stands or has no more.
  while (ids.length) {
    const edits = await source.read(
      [
        {
          kinds: [40003],
          "#h": bare["#h"] ?? [],
          "#e": ids,
          limit: EDIT_PAGE,
          ...before,
        },
      ],
      options,
    );
    removable = [...removable, ...edits];
    const deletions = removable.length
      ? await source.read(
          [
            {
              kinds: [5, 9005],
              "#e": removable.map((event) => event.id),
              limit: 500,
            },
          ],
          options,
        )
      : [];
    removable = [];
    events.push(...edits, ...deletions);
    const last = edits.at(-1);
    if (!last || edits.length < EDIT_PAGE) break;
    const standing = edits.filter(
      (edit) => !deletions.some((deletion) => hasTag(deletion, "e", edit.id)),
    );
    ids = ids.filter((id) => !standing.some((edit) => hasTag(edit, "e", id)));
    before = { until: last.created_at, before_id: last.id };
  }
  return events;
}
/** The relay's membership notices in a channel, newest first, below `cursor`
 * by the same composite keyset the window pages use. */
export function noticeFilter(
  channelId: string,
  relayAuthor: string,
  cursor: WindowCursor | null,
): ReadFilter {
  return {
    kinds: [40099],
    "#h": [channelId],
    authors: [relayAuthor],
    limit: NOTICE_PAGE_SIZE,
    ...(cursor ? { until: cursor.createdAt, before_id: cursor.eventId } : {}),
  };
}
/** The relay answers each served window with exactly one signed kind 39006 bounds event. Anything else is rejected;
 * an absent or malformed bound must never be mistaken for "no more history". */
export function parseWindow(
  channelId: string,
  cursor: WindowCursor | null,
  relayAuthor: string,
  events: readonly RelayEvent[],
): WindowPage {
  const suffix = cursor
    ? `${channelId}:${cursor.createdAt}:${cursor.eventId}`
    : `${channelId}:head`;
  const bounds = events.filter(
    (event) =>
      event.kind === 39006 &&
      event.pubkey === relayAuthor &&
      hasTag(event, "h", channelId) &&
      hasTag(event, "d", suffix),
  );
  const [bound] = bounds;
  if (bounds.length !== 1 || !bound)
    throw new Error("Channel history response has invalid window bounds");
  const body = objectBody(bound.content);
  if (!body) throw new Error("Channel history bounds are malformed");
  if (typeof body.has_more !== "boolean")
    throw new Error("Channel history bounds omit has_more");
  const next = body.next_cursor;
  let nextCursor: WindowCursor | null = null;
  if (next != null) {
    if (
      !isObject(next) ||
      typeof next.created_at !== "number" ||
      !Number.isSafeInteger(next.created_at) ||
      next.created_at < 0 ||
      typeof next.id !== "string" ||
      !/^[0-9a-f]{64}$/.test(next.id)
    )
      throw new Error("Channel history cursor is malformed");
    nextCursor = { createdAt: next.created_at, eventId: next.id };
    // History order is descending timestamp, then ascending id. Equal-time
    // pages must move to a lexically greater id; a repeated cursor is not progress.
    if (
      cursor &&
      (nextCursor.createdAt > cursor.createdAt ||
        (nextCursor.createdAt === cursor.createdAt &&
          nextCursor.eventId <= cursor.eventId))
    )
      throw new Error("Channel history cursor does not advance");
  }
  if (body.has_more !== (nextCursor !== null))
    throw new Error("Channel history bounds contradict their cursor");
  return {
    events: events.filter((event) => event.kind !== 39006),
    hasMore: body.has_more,
    cursor: nextCursor,
  };
}
