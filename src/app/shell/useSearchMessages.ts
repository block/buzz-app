import { plainText } from "../../features/markdown/plain-text";
import { workflowOwner } from "../../features/relay/workflow-attribution";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { prefixSearchText, searchDebounce } from "../../shared/search-debounce";
import { objectBody } from "../../features/relay/body";
import { readLatestEdits } from "../../features/relay/latest-edits";
import {
  sentFromThread,
  threadReference,
} from "../../features/relay/thread-reference";
import { readForward } from "../../features/relay/forwarded-message";
import {
  imetaAttachmentUrls,
  projectMessageBody,
} from "../../features/relay/fold";
import type { PreviewMentions } from "../../features/messages/PreviewText";
import { readTeamMentions } from "../../features/relay/team-mentions";
import type { RelaySession } from "../../features/relay/session";
import type { EventData, ReadFilter } from "../../features/relay/events";
import { ReadError } from "../../features/relay/errors";
import type { Profile } from "../../features/relay/contracts";
import { foldProfiles } from "../../features/relay/profiles";
import { searchedProfiles } from "../../features/relay/profile-search";
import {
  VERIFIED_PROFILE_BATCH,
  type VerifiedProfile,
} from "../../features/relay/verified-profile";
import { verifiedName } from "../../features/profiles/useVerifiedNames";
import { normalizeName } from "../../features/search/person-match";
import { messageHasLink } from "../../features/search/message-links";
import { isNamed } from "./named-person";
import {
  AUTHOR_PROMPT_RE,
  isHexPubkey,
  isViewerHandle,
  normalizeFromHandle,
  normalizeInChannel,
  operatorMatches,
  parseAuthorKindFilter,
  parseSearchOperators,
  searchTextSyntax,
} from "./parseSearchOperators";

const noAgentNames: ReadonlyMap<string, string> = new Map();
export const PAGE_SIZE = 20;

export type SearchSort = "relevance" | "newest";

/**
 * What a search needs beyond the relay's own filter: the conversations,
 * authorship and message traits that `to:`, `is:` and `has:` ask for.
 */
export type SearchConstraints = Readonly<{
  /**
   * The direct messages (and group chats) results may come from, by channel
   * id: `is:dm`, or `to:` a person. Empty allows none. Null does not limit.
   */
  directMessages: readonly string[] | null;
  /** `to:` without `from:`: the viewer's own messages. */
  sent: boolean;
  /** `is:thread`: replies in a thread. */
  thread: boolean;
  /** `has:link`: a message that draws a link. */
  link: boolean;
}>;

export const noConstraints: SearchConstraints = {
  directMessages: null,
  sent: false,
  thread: false,
  link: false,
};

/** The most channels one relay filter may name. Past it the relay is not asked
 * to scope a read; hits are still limited to those conversations here. */
const SCOPE_MAX = 2048;
/** The most channels one `resolve` takes. */
const RESOLVE_BATCH = 128;
/** Pages read to fill one page of hits when a read drops some of them. */
const SCAN_PAGES = 5;

export type SearchMessage = Readonly<{
  id: string;
  channelId: string;
  authorId: string;
  workflowOwnerId?: string | undefined;
  /** The hit mentions the viewer, as unread mentions count it. */
  mentionsViewer?: true;
  /** Kind 40002: self-declared agent output, as message rows read it. */
  agentEnvelope?: true;
  createdAt: number;
  preview: string;
  /** The searchable text, whitespace kept, for snippets and previews. */
  text: string;
  /** The message's signed mentions, which its chips bind. */
  mentioned: PreviewMentions;
  /** The thread a reply belongs to, from its signed tags. */
  threadRootId?: string;
}>;

/** Message kinds search returns: chat, agent and diff messages. Ranked
 * search resolves hit channels only for these (see the relay session). */
export const SEARCH_KINDS = [9, 40002, 40008];

/** A message event's readable text. */
export function eventText(event: { kind: number; content: string }) {
  if (event.kind !== 40002) return event.content;
  const body = objectBody(event.content);
  // An edit of agent output can be plain text, as message rows read it.
  if (!body) return event.content;
  return typeof body.content === "string" ? body.content : "Agent message";
}

type IndexedEvent = {
  kind: number;
  content: string;
  tags: readonly (readonly string[])[];
};

/** Whether `has:link` matches an indexed event: a link in its body as the
 * conversation renders it, with attachments projected out whether or not it
 * mentions anyone. A patch renders as a diff, not links. */
export function eventHasLink(event: IndexedEvent) {
  if (event.kind === 40008) return false;
  const { content } = projectMessageBody(
    event.kind,
    eventText(event),
    imetaAttachmentUrls(event),
    readForward(event),
  );
  return messageHasLink(content);
}

/** An indexed event's text as it reads, without Markdown syntax and with
 * spoilers hidden, for snippets and previews. It keeps the raw body, with
 * attachment names and image markers, so a search for a file name shows it;
 * only chips bind the projected body (`eventMentions`), and past an
 * attachment the preview's text check leaves names as text. */
export function searchText(event: { kind: number; content: string }) {
  return plainText(eventText(event), { limit: 4000 });
}

/** An indexed event's body and signed mentions, read from its tags as a
 * message reads them: `p` recipients, two-field `mention` references, teams and
 * the thread a channel copy came from. A patch shows as raw text, so it
 * binds no one. */
export function eventMentions(event: IndexedEvent): PreviewMentions {
  if (event.kind === 40008) return { content: "", mentions: [] };
  const keys = (pick: (tag: readonly string[]) => boolean) => [
    ...new Set(
      event.tags.flatMap((tag) =>
        pick(tag) && tag[1] && isHexPubkey(tag[1]) ? [tag[1]] : [],
      ),
    ),
  ];
  const mentions = keys(([name]) => name === "p");
  const mentionReferences = keys(
    (tag) => tag.length === 2 && tag[0] === "mention",
  );
  const copy = sentFromThread(event);
  const forward = readForward(event);
  if (!mentions.length && !mentionReferences.length && !copy && !forward)
    return { content: eventText(event), mentions };
  const { content, seams, quoteStart } = projectMessageBody(
    event.kind,
    eventText(event),
    imetaAttachmentUrls(event),
    forward,
  );
  const teams = readTeamMentions(event.tags);
  return {
    content,
    mentions,
    mentionReferences,
    ...(teams.length ? { teamMentions: teams } : {}),
    ...(seams.length ? { attachmentSeams: seams } : {}),
    ...(quoteStart !== undefined ? { quoteStart } : {}),
    ...(copy ? { sentFromThread: copy } : {}),
  };
}
type Result = {
  owner: object;
  messages: readonly SearchMessage[];
  error?: string;
  ambiguousAuthor?: boolean;
  /** The one author a typed `from:` name resolved to. */
  namedAuthor?: string;
  /** The resolved filter and the page that follows, while one may exist. */
  next?: { filter: ReadFilter; page: number };
  loadingMore?: boolean;
  moreError?: string;
};

/** A search's messages and the page that follows, for reopening it without
 * asking again. They answer only the same search in the same session. */
export type FoundMessages = {
  session: RelaySession;
  search: string;
  result: Pick<Result, "messages" | "next">;
};

/** Returns the single non-empty channel tag on a searchable message kind. */
export function searchChannelId(
  event: Pick<EventData, "kind" | "tags">,
): string | undefined {
  if (!SEARCH_KINDS.includes(event.kind)) return undefined;
  let channelId: string | undefined;
  for (const [name, value] of event.tags) {
    if (name !== "h") continue;
    if (channelId !== undefined || !value) return undefined;
    channelId = value;
  }
  return channelId;
}

/** The one known, non-huddle channel a searchable message is in, else
 * undefined. */
function knownChannelId(
  session: RelaySession,
  event: Pick<EventData, "kind" | "tags">,
) {
  const channelId = searchChannelId(event);
  const channel = channelId && session.channels.get?.(channelId);
  return channel && !channel.huddle ? channelId : undefined;
}

/** Converts a message event into a search row (`SearchMessage`): one of
 * `SEARCH_KINDS` in exactly one known, non-huddle channel, else undefined.
 * Relay hits and the device index share it. */
export function searchMessageFromEvent(
  session: RelaySession,
  event: EventData,
): SearchMessage | undefined {
  const channelId = knownChannelId(session, event);
  if (!channelId) return undefined;
  // Callers apply the message's latest edit first (latest-edits.ts). Exact
  // navigation owns current content/deletion checks when opened.
  const text = searchText(event);
  const root = threadReference(event)?.rootId;
  const owner = workflowOwner(event, session.workflowAuthority);
  const tagged = (name: string) =>
    event.tags.some(([key, value]) => key === name && value === session.viewer);
  return {
    id: event.id,
    channelId,
    authorId: event.pubkey,
    workflowOwnerId: owner,
    // As unread counts mentions: the relay also tags a workflow's owner,
    // whose own workflow mentions them only through its explicit targets.
    ...(tagged("p") &&
    (owner !== session.viewer || tagged("buzz:workflow-mention"))
      ? { mentionsViewer: true as const }
      : {}),
    ...(event.kind === 40002 ? { agentEnvelope: true as const } : {}),
    createdAt: event.created_at,
    preview: text.replace(/\s+/g, " ").trim().slice(0, 240) || "Attachment",
    text,
    mentioned: eventMentions(event),
    ...(root ? { threadRootId: root } : {}),
  };
}

/** One relay page of hits, mapped to messages, and whether another may follow. */
async function readPage(
  session: RelaySession,
  channelId: string | null | undefined,
  filter: ReadFilter,
  page: number,
  signal: AbortSignal,
  limits: SearchConstraints = noConstraints,
  /** The relay already applies every limit: nothing is dropped here. */
  exact = true,
) {
  // Revalidate public previews on every scoped read. Joined members are
  // skipped by resolve; a retained public preview is not live authority.
  const scope = filter["#h"];
  if (scope) {
    for (let start = 0; start < scope.length; start += RESOLVE_BATCH)
      await session.channels.resolve?.(
        scope.slice(start, start + RESOLVE_BATCH),
        { signal, priority: "foreground" },
      );
    const known = scope.filter((id) => session.channels.get?.(id));
    if (!known.length) return { messages: [], more: false, nextPage: page + 1 };
    // The session refuses a read that names any conversation it still holds
    // only from the cache, so one of those can't fail the search of the rest.
    const live = known.filter((id) => !session.channels.get?.(id)?.cached);
    filter = { ...filter, "#h": live.length ? live : known };
  }
  const options = { signal, priority: "foreground", fresh: true } as const;
  const direct = limits.directMessages && new Set(limits.directMessages);
  // Whether a hit is where, and in the thread, the search asks. An edit
  // changes neither.
  const placed = (event: EventData) => {
    const id = knownChannelId(session, event);
    return (
      !!id &&
      (!channelId || id === channelId) &&
      (!direct || direct.has(id)) &&
      (!limits.thread || !!threadReference(event)?.rootId)
    );
  };
  // Offsets shift while a read spans pages, so a hit can come back twice.
  const found = new Map<string, EventData>();
  /** Hits that count toward a page: for `has:link`, by their original text. */
  let kept = 0;
  let more = false;
  let at = page;
  let limit = filter.limit ?? PAGE_SIZE;
  // A first read can span several pages at once: the next one follows them.
  let nextPage = page + Math.max(1, Math.round(limit / PAGE_SIZE));
  for (let scanned = 1; ; scanned++) {
    const { events, relayCount } = await session.readPage(
      [at > 1 ? { ...filter, limit, page: at } : { ...filter, limit }],
      options,
    );
    signal.throwIfAborted();
    for (const event of events) {
      if (found.has(event.id) || !placed(event)) continue;
      found.set(event.id, event);
      if (!limits.link || eventHasLink(event)) kept++;
    }
    // The relay pages by offset, so only a full page can have a successor.
    more = relayCount >= limit;
    // Hits this client drops leave a short page: read on, within bounds,
    // until a page's worth is kept.
    if (exact || !more || kept >= PAGE_SIZE || scanned >= SCAN_PAGES) break;
    at = nextPage++;
    limit = PAGE_SIZE;
  }
  // The relay answers with original messages. Shown as they are, a hit would
  // still show what an edit took out, and `has:link` would judge it. One read
  // covers every page scanned.
  const current = await readLatestEdits(session, [...found.values()], options);
  const messages = current.flatMap((event) => {
    if (limits.link && !eventHasLink(event)) return [];
    const message = searchMessageFromEvent(session, event);
    return message ? [message] : [];
  });
  return { messages, more, nextPage };
}

/** Later pages extend the list. Offsets can shift between reads, so a repeated
 * hit is dropped, and a newest-first list keeps the relay's own order. */
function appendPage(
  previous: readonly SearchMessage[],
  page: readonly SearchMessage[],
  newestFirst: boolean,
) {
  const seen = new Set(previous.map(({ id }) => id));
  const merged = [...previous, ...page.filter(({ id }) => !seen.has(id))];
  return newestFirst
    ? merged.sort(
        (a, b) =>
          b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
    : merged;
}

/** The part of typed `text` a message search asks the relay for. A prefix
 * search answers a short last word with no hits, so it is left out; quotes and
 * exclusions are asked for whole. Empty when no word is long enough. */
export const searchedText = (text: string) =>
  searchTextSyntax(text).fullText ? text : prefixSearchText(text);

/** Finite, ranked results belong to this palette, which may keep them while it
 * is closed, not to a retained event view. */
export function useSearchMessages(
  session: RelaySession,
  query: string,
  scopedChannelId?: string,
  operatorChannelId?: string | null,
  /** Selectable agents' own names, by public key. The author picker matches
   * an agent by its own name too, so a completed author name resolves the
   * same way. */
  agentNames: ReadonlyMap<string, string> = noAgentNames,
  /** Newest is honored only by relays advertising `buzz-search-sort`. */
  sort: SearchSort = "relevance",
  /** Pages the first relevance-ranked read asks for at once, so a reranker
   * sees more than one. Later pages are read one at a time. */
  rankedPages = 1,
  /** `to:`, `is:` and `has:`, which the caller resolves from the query. */
  constraints: SearchConstraints = noConstraints,
  /** What this search found before it closed. Read once. */
  kept?: FoundMessages,
) {
  const ordinaryChannel = useCallback(
    (id: string, includePending = false) => {
      const channel = session.channels.get?.(id);
      return (
        !!channel &&
        !channel.huddle &&
        (includePending || !channel.metadataPending)
      );
    },
    [session],
  );
  const typed = useMemo(() => parseSearchOperators(query), [query]);
  const { fullText, positive } = searchTextSyntax(typed.text);
  const text = searchedText(typed.text);
  // What the relay is asked. A key that doesn't change it, such as a space or
  // the first letters of a next word, keeps the results.
  const { from, in: within, since, until } = typed;
  const parsed = useMemo(
    () => ({ text, from, in: within, since, until }),
    [text, from, within, since, until],
  );
  // Rerun the search only when the names change, not on every new map.
  const agentKey = JSON.stringify([...agentNames]);
  const agents = useMemo(
    () => new Map<string, string>(JSON.parse(agentKey)),
    [agentKey],
  );
  // Rerun the search only when the constraints change, not on every new object.
  const constraintKey = JSON.stringify(constraints);
  const limits = useMemo(
    () => JSON.parse(constraintKey) as SearchConstraints,
    [constraintKey],
  );
  const channelId = scopedChannelId ?? operatorChannelId;
  // The conversations the relay is asked to read: the one named, limited to
  // the direct messages allowed, or those messages themselves when they fit.
  const direct = limits.directMessages;
  const scope = useMemo(
    () =>
      channelId
        ? direct && !direct.includes(channelId)
          ? []
          : [channelId]
        : direct && direct.length <= SCOPE_MAX
          ? direct
          : null,
    [channelId, direct],
  );
  const exact = !limits.thread && !limits.link && (!direct || !!scope);
  const unresolvedChannel =
    !scopedChannelId &&
    !!(parsed.in && normalizeInChannel(parsed.in)) &&
    !channelId;
  const [attempt, setAttempt] = useState(0);
  const authorKind =
    parsed.from && session.searchFrom
      ? parseAuthorKindFilter(parsed.from)
      : undefined;
  const hasFilters =
    !!(parsed.from && normalizeFromHandle(parsed.from)) ||
    !!(parsed.in && normalizeInChannel(parsed.in)) ||
    parsed.since !== null ||
    parsed.until !== null ||
    direct !== null ||
    limits.thread ||
    limits.link;
  // An unfinished author token is an identity prompt, not free-text search.
  // Both from:name and from:@name take the same picker path until an exact key
  // is selected (or the token is completed with a space).
  // `me` is the viewer and `people`/`agents` are author-kind filters, never names to pick.
  const unfinishedAuthor = operatorMatches(query, AUTHOR_PROMPT_RE).at(-1);
  const authorPrompt =
    !!unfinishedAuthor &&
    !isHexPubkey(unfinishedAuthor[2] ?? "") &&
    !isViewerHandle(unfinishedAuthor[2] ?? "") &&
    !(
      !unfinishedAuthor[1] &&
      session.searchFrom &&
      parseAuthorKindFilter(unfinishedAuthor[2] ?? "")
    );
  // A full-text search needs something to find, not only exclusions.
  const textSearchable = fullText ? positive : !!text;
  const canSearch =
    !authorPrompt &&
    // A filter alone reads history; typed text is always a relay search.
    // `search_from` needs search text on the relay; without text, wait for
    // words rather than running an unfiltered history read.
    (typed.text ? textSearchable : hasFilters && !authorKind);
  const newest = sort === "newest" && session.searchSort;
  // Without text the relay reads its ordinary newest-first history.
  const newestFirst = newest || !typed.text;
  const firstPages = newestFirst ? 1 : rankedPages;
  // Only evidence consulted by this resolution can invalidate its results.
  // Other views verify unrelated people without resetting these pages.
  const verification = useMemo(() => {
    const profiles = session.profiles;
    const subjects = new Map(
      [
        ...(channelId
          ? (session.channels.get?.(channelId)?.members ?? [])
          : []),
        ...agents.keys(),
      ].map((key) => [key, !!profiles.verifiedHeld?.(key)]),
    );
    let authority = profiles.verifiedAuthority?.();
    let seen = profiles.verifiedRevision?.() ?? 0;
    let revision = 0;
    return {
      consult(keys: Iterable<string>) {
        for (const key of keys)
          if (!subjects.has(key))
            subjects.set(key, !!profiles.verifiedHeld?.(key));
      },
      snapshot() {
        if (
          !parsed.from ||
          isHexPubkey(parsed.from) ||
          isViewerHandle(parsed.from) ||
          authorKind
        )
          return 0;
        const next = profiles.verifiedRevision?.() ?? 0;
        const current = profiles.verifiedAuthority?.();
        if (next === seen && current === authority) return revision;
        let changed = current !== authority;
        for (const [key, held] of subjects) {
          const now = !!profiles.verifiedHeld?.(key);
          if (now !== held || profiles.verifiedSince?.(key, seen))
            changed = true;
          subjects.set(key, now);
        }
        seen = next;
        authority = current;
        if (changed) revision++;
        return revision;
      },
    };
  }, [session, parsed, channelId, agents, authorKind]);
  const verifiedRevision = useSyncExternalStore(
    session.profiles.subscribe,
    verification.snapshot,
  );
  const owner = useMemo(
    () => ({
      session,
      parsed,
      fullText,
      channelId,
      unresolvedChannel,
      attempt,
      newest,
      verifiedRevision,
      firstPages,
      constraintKey,
    }),
    [
      session,
      parsed,
      fullText,
      channelId,
      unresolvedChannel,
      attempt,
      newest,
      verifiedRevision,
      firstPages,
      constraintKey,
    ],
  );
  const asked = JSON.stringify([
    parsed,
    fullText,
    channelId ?? null,
    newest,
    constraintKey,
  ]);
  const [result, setResult] = useState<Result | undefined>(() =>
    kept?.session === session && kept.search === asked
      ? { ...kept.result, owner }
      : undefined,
  );
  const [keptOwner] = useState(result?.owner);
  // The copied result changes synchronously even if React has not committed it yet.
  const copied = useRef(result);
  // A page read belongs to the result it extends; a new search aborts it.
  const more = useRef<AbortController>(undefined);
  const replace = useCallback((next: Result | undefined) => {
    copied.current = next;
    setResult(next);
  }, []);
  useEffect(
    () =>
      session.channels.subscribeList(() => {
        const previous = copied.current;
        if (!previous) return;
        // Keep bounded search evidence so completed classification can reveal
        // ordinary results, while render always checks the current destination.
        replace({
          ...previous,
          messages: previous.messages.filter((message) =>
            ordinaryChannel(message.channelId, true),
          ),
        });
      }),
    [session, replace, ordinaryChannel],
  );
  // Kept messages aren't searched again, so only a new search may abort their
  // next page: nothing else would ask for it again.
  useEffect(() => {
    if (owner === keptOwner) return () => more.current?.abort();
  }, [owner, keptOwner]);
  useEffect(() => {
    if (!canSearch || unresolvedChannel) return;
    if (owner === keptOwner) return;
    const controller = new AbortController();
    // Typeahead waits for a brief typing pause; cancellation also owns the delay.
    const cancel = searchDebounce(() => {
      void (async (): Promise<{
        messages: readonly SearchMessage[];
        next?: Result["next"];
        ambiguousAuthor?: boolean;
        namedAuthor?: string;
      }> => {
        // `to:` a person with no conversation with them, or none to search.
        if (scope?.length === 0) return { messages: [] };
        let author: string | undefined;
        let namedAuthor: string | undefined;
        if (!parsed.from && limits.sent) {
          if (!session.viewer) return { messages: [] };
          author = session.viewer;
        } else if (parsed.from && !authorKind) {
          if (isHexPubkey(parsed.from)) {
            author = parsed.from.toLowerCase();
          } else if (isViewerHandle(parsed.from)) {
            if (!session.viewer) return { messages: [] };
            author = session.viewer;
          } else {
            const typed = normalizeFromHandle(parsed.from).trim();
            const handle = normalizeName(typed);
            if (!handle) return { messages: [] };
            const knownMembers = channelId
              ? (session.channels.get?.(channelId)?.members ?? [])
              : [];
            verification.consult([...knownMembers, ...agents.keys()]);
            if (knownMembers.length) {
              await session.profiles.ensure(knownMembers, "foreground");
              controller.signal.throwIfAborted();
            }
            let remoteNames: ReadonlyMap<string, VerifiedProfile> | undefined;
            // Kind 0 loads before the shared verified subscription settles.
            // Check every still-unknown member before treating a public-name
            // match as unique; another member may own that verified alias.
            const authority = session.profiles.verifiedAuthority?.();
            const pending = authority
              ? knownMembers.filter(
                  (pubkey) => !session.profiles.verifiedHeld?.(pubkey),
                )
              : [];
            const checkedNames = new Map<string, VerifiedProfile>();
            for (
              let start = 0;
              start < pending.length;
              start += VERIFIED_PROFILE_BATCH
            ) {
              const checked = await session.directMessages.verified(
                pending.slice(start, start + VERIFIED_PROFILE_BATCH),
                controller.signal,
              );
              controller.signal.throwIfAborted();
              if (
                !checked ||
                checked.authority !== authority ||
                session.profiles.verifiedAuthority?.() !== authority
              )
                throw new Error("Author names changed.");
              for (const [pubkey, profile] of checked.profiles)
                checkedNames.set(pubkey, profile);
            }
            if (pending.length) remoteNames = checkedNames;
            // Shared labels can qualify namesakes. Their signed profile names
            // still participate in exact-name ambiguity.
            const originals = foldProfiles(
              [...new Set([...knownMembers, ...agents.keys()])].flatMap(
                (pubkey) => {
                  const event = session.profiles.event?.(pubkey);
                  return event ? [event] : [];
                },
              ),
            );
            // Exact completion accepts the same profile and verified aliases
            // as the picker, independently of the device's display preference.
            const named = (pubkey: string, profile?: Profile) => {
              const shared = session.profiles.snapshot().get(pubkey);
              const original = originals.get(pubkey);
              const verified =
                shared?.verified ??
                (session.profiles.verifiedHeld?.(pubkey)
                  ? undefined
                  : remoteNames
                    ? remoteNames.get(pubkey)
                    : verifiedName(session.profiles, pubkey));
              return isNamed(typed, {
                profile,
                original,
                verified,
                called: agents.get(pubkey),
              });
            };
            // Selectable agents are offered wherever the picker runs, so they
            // are always candidates, alongside members or relay matches.
            const agentMatches = [...agents.keys()].filter((pubkey) =>
              named(pubkey, session.profiles.snapshot().get(pubkey)),
            );
            const scoped = knownMembers.filter((pubkey) =>
              named(pubkey, session.profiles.snapshot().get(pubkey)),
            );
            const resolve = (keys: readonly string[]) => {
              const unique = [...new Set(keys)];
              if (unique.length > 1) return { ambiguous: true };
              return { author: unique[0] };
            };
            if (scoped.length) {
              const found = resolve([...scoped, ...agentMatches]);
              if (found.ambiguous)
                return { messages: [], ambiguousAuthor: true };
              author = found.author;
            } else {
              // Relay name search is limited. A match outside its first page
              // is unknown, so a full page is as ambiguous as duplicate names.
              // The relay does not fold accents, so it gets the typed text.
              const limit = 40;
              const candidates = await session.searchProfiles(
                typed.toLowerCase(),
                { limit, signal: controller.signal },
              );
              const profiles = searchedProfiles(
                candidates,
                session.profiles.verifiedAuthority?.(),
              );
              verification.consult(profiles.keys());
              const checked = await session.directMessages.verified(
                [...profiles.keys()],
                controller.signal,
              );
              controller.signal.throwIfAborted();
              if (
                authority &&
                (!checked ||
                  checked.authority !== authority ||
                  session.profiles.verifiedAuthority?.() !== authority)
              )
                throw new Error("Author names changed.");
              remoteNames = checked?.profiles;
              const matches = [...profiles]
                .filter(
                  ([pubkey, profile]) =>
                    named(pubkey, profile) || pubkey === handle,
                )
                .map(([pubkey]) => pubkey);
              const found = resolve([...matches, ...agentMatches]);
              if (found.ambiguous || candidates.length >= limit)
                return { messages: [], ambiguousAuthor: true };
              author = found.author;
            }
            if (!author) return { messages: [] };
            namedAuthor = author;
          }
        }
        const filter: ReadFilter = {
          kinds: SEARCH_KINDS,
          ...(parsed.text
            ? {
                search: parsed.text,
                search_mode: fullText
                  ? ("fulltext" as const)
                  : ("prefix" as const),
                ...(newest ? { search_sort: "newest" as const } : {}),
                ...(authorKind ? { search_from: authorKind } : {}),
              }
            : {}),
          limit: PAGE_SIZE,
          ...(scope ? { "#h": scope } : {}),
          ...(author ? { authors: [author] } : {}),
          ...(parsed.since !== null ? { since: parsed.since } : {}),
          ...(parsed.until !== null ? { until: parsed.until } : {}),
        };
        const read = (limit: number) =>
          readPage(
            session,
            channelId,
            { ...filter, limit },
            1,
            controller.signal,
            limits,
            exact,
          );
        let pages = firstPages;
        let page: Awaited<ReturnType<typeof read>>;
        try {
          page = await read(PAGE_SIZE * pages);
        } catch (error) {
          // Full events can overflow the read budget across several pages
          // when one page fits: the search still shows that page.
          if (
            pages === 1 ||
            !(error instanceof ReadError && error.kind === "invalid-response")
          )
            throw error;
          pages = 1;
          page = await read(PAGE_SIZE);
        }
        // Offsets count in the later pages' size: after n first pages, the
        // next is page n + 1, further on when a read went past dropped hits.
        return {
          messages: page.messages,
          ...(namedAuthor ? { namedAuthor } : {}),
          ...(page.more
            ? {
                next: {
                  filter: { ...filter, limit: PAGE_SIZE },
                  page: page.nextPage,
                },
              }
            : {}),
        };
      })()
        .then(({ messages, next, ambiguousAuthor, namedAuthor }) => {
          if (controller.signal.aborted) return;
          replace({
            owner,
            messages,
            ...(next ? { next } : {}),
            ...(ambiguousAuthor ? { ambiguousAuthor } : {}),
            ...(namedAuthor ? { namedAuthor } : {}),
          });
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted)
            replace({
              owner,
              messages: [],
              error: `Message search couldn’t finish${error instanceof Error && error.message ? `: ${error.message.slice(0, 240)}` : "."}${scopedChannelId ? " Try again." : " Pages and conversations are still available."}`,
            });
        });
    });
    return () => {
      cancel();
      controller.abort();
      more.current?.abort();
    };
  }, [
    canSearch,
    session,
    parsed,
    fullText,
    channelId,
    unresolvedChannel,
    owner,
    keptOwner,
    replace,
    scopedChannelId,
    agents,
    newest,
    authorKind,
    verification,
    firstPages,
    limits,
    scope,
    exact,
  ]);
  const loadMore = useCallback(() => {
    const base = copied.current;
    if (base?.owner !== owner || !base.next || base.loadingMore) return;
    const { filter, page } = base.next;
    const controller = new AbortController();
    more.current = controller;
    const { moreError: _, ...rest } = base;
    replace({ ...rest, loadingMore: true });
    void readPage(
      session,
      channelId,
      filter,
      page,
      controller.signal,
      limits,
      exact,
    )
      .then((next) => {
        const previous = copied.current;
        if (controller.signal.aborted || !previous) return;
        const { next: _, loadingMore: __, ...rest } = previous;
        replace({
          ...rest,
          messages: appendPage(previous.messages, next.messages, newestFirst),
          ...(next.more ? { next: { filter, page: next.nextPage } } : {}),
        });
      })
      .catch((error: unknown) => {
        const previous = copied.current;
        if (controller.signal.aborted || !previous) return;
        const { loadingMore: _, ...rest } = previous;
        replace({
          ...rest,
          moreError: `More messages couldn’t load${error instanceof Error && error.message ? `: ${error.message.slice(0, 240)}` : "."}`,
        });
      });
  }, [owner, replace, session, channelId, newestFirst, limits, exact]);
  // Typing a first short word after a filter asks nothing new, so the owner
  // stays, but its history doesn't answer that text.
  const current = canSearch && result?.owner === owner ? result : undefined;
  // A typed name is resolved again: whose it is can change.
  const keepable =
    current &&
    !current.error &&
    !current.ambiguousAuthor &&
    !current.namedAuthor;
  return {
    messages: (current?.messages ?? []).filter((message) =>
      ordinaryChannel(message.channelId),
    ),
    loading: canSearch && !unresolvedChannel && !current,
    /** Every typed word is too short to search messages. */
    tooShort: !!typed.text && !fullText && !text,
    /** The text only excludes words, so there is nothing to search for. */
    onlyExclusions: fullText && !positive,
    /** `from:people` / `from:agents` filters text search only; without text, nothing is read. */
    needsText: !!authorKind && !typed.text,
    error: current?.error,
    ambiguousAuthor: current?.ambiguousAuthor,
    namedAuthor: current?.namedAuthor,
    newestFirst,
    hasMore: !!current?.next,
    /** These are the messages kept from before it closed. */
    reopened: owner === keptOwner,
    /** What to keep for reopening this search, once it has answered. */
    found: keepable
      ? {
          session,
          search: asked,
          result: {
            messages: current.messages,
            ...(current.next ? { next: current.next } : {}),
          },
        }
      : undefined,
    loadingMore: !!current?.loadingMore,
    moreError: current?.moreError,
    loadMore,
    retry: () => setAttempt((value) => value + 1),
  };
}
