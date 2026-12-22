import {
  Component,
  Fragment,
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import {
  buzzToolTitle,
  promptEventIds,
  sectionTitle,
  sentEventIds,
  type PromptSection,
  type ToolItem,
  type Transcript,
  type TranscriptItem,
  type TranscriptTurn,
} from "./activity-transcript";
import {
  collectMatchingItems,
  computeDiffSummary,
  countFailedChildren,
  describePromptOrigin,
  extractFailureSummary,
  formatTokens,
  humanizeTool,
  isFailureTurn,
  isToolOwnFailure,
  isToolRunning,
  segmentTurn,
  stripMarkdownPreview,
  summarizeEditedFiles,
  turnStatus,
  walkItems,
  type FilterMode,
  type ParsedDiff,
  type PromptOrigin,
  type TurnSegment,
} from "./transcript-presentation";
import { fitsDocumentRenderBudget } from "../markdown/document-profile";
import {
  MarkdownDocument,
  sharedComponents,
} from "../markdown/MarkdownDocument";
import type { MarkdownProfile } from "../markdown/profiles";
import {
  ArrowsInIcon,
  ArrowsLeftRightIcon,
  BellIcon,
  BulbIcon,
  CaretRightIcon,
  CheckCircleIcon,
  ClockIcon,
  CopyIcon,
  DotsThreeIcon,
  EyeIcon,
  FileCodeIcon,
  FileTextIcon,
  GlobeIcon,
  ListChecksIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  QuestionIcon,
  ShieldIcon,
  TerminalWindowIcon,
  TrashIcon,
  WarningCircleIcon,
  WrenchIcon,
  XCircleIcon,
} from "../../shared/design-system/icons/index";
import { formatFullTimestamp, formatTime } from "../../shared/datetime";
import { useClockFormat } from "../../shared/clock-preference";
import { writeClipboardText } from "../../shared/clipboard";
import { CopyLabel, useCopyFeedback } from "../../shared/CopyFeedback";
import styles from "./ActivityTranscript.module.css";
import referenceStyles from "../../shared/InlineReference.module.css";
import type { AgentViewProps } from "./service";
import { TypingDots } from "../../shared/design-system/ui/TypingDots";
import { ShimmerText } from "../../shared/design-system/ui/ShimmerText";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { readerInputs } from "../profiles/target";
import { useAvatarPreview } from "../profiles/use-avatar-preview";
import { bundledPoster } from "./avatar-packs";
import { AgentsContext } from "./react";
import { useProfileGeneration } from "../relay/react";
import type { ProfileQueries } from "../relay/profile-directory";

type TurnState = "working" | "unknown" | "ended";
type DensityMode = "summary" | "detailed";
type DensityCommand = Readonly<{ mode: DensityMode; rev: number }>;

const noSubscribe = () => () => {};
const none = () => undefined;

const PeopleContext = createContext<{
  profiles?: ProfileQueries | undefined;
  community?: string | undefined;
}>({});

const RowContext = createContext<{
  picture?: string | undefined;
  focused?: string | undefined;
}>({});

/** The Buzz events a profile was opened for, most wanted first, and the
 * reader's input count then. A transcript showing one of their turns shows it
 * first, once, and then reports `done`. */
export const TranscriptFocus = createContext<
  { events: readonly string[]; inputs: number; done(): void } | undefined
>(undefined);

function focusedEntry(transcript: Transcript, events: readonly string[]) {
  const turns = [...transcript.turns].reverse();
  for (const event of events)
    for (const turn of turns) {
      const item = turn.items.find((entry) => shows(entry, event));
      if (item) return `item:${item.id}`;
      if (turn.triggeringEventIds.includes(event)) return `turn:${turn.turnId}`;
    }
  return undefined;
}

function shows(item: TranscriptItem, event: string): boolean {
  switch (item.type) {
    case "prompt":
      return promptEventIds(item.sections).includes(event);
    case "message":
      return item.messageId === event;
    case "tool":
      return (
        sentEventIds(item.output).includes(event) ||
        !!item.children?.some((child) => shows(child, event))
      );
    default:
      return false;
  }
}

const ICONS: Record<string, typeof WrenchIcon> = {
  execute: TerminalWindowIcon,
  read: EyeIcon,
  edit: PencilSimpleIcon,
  delete: TrashIcon,
  move: PencilSimpleIcon,
  search: MagnifyingGlassIcon,
  fetch: GlobeIcon,
  think: BulbIcon,
};

const STATUS_BADGE: Record<string, string> = {
  pending: "Pending",
  in_progress: "Running",
  failed: "Failed",
  terminated: "Terminated",
  yielded: "Yielded",
};

const time = (at: number) => formatTime(at / 1000);
const known = (at: number) => !!at && !Number.isNaN(new Date(at).getTime());

export function duration(ms: number) {
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const minutes = Math.floor(ms / 60_000);
  return `${minutes}m ${Math.floor((ms % 60_000) / 1000)}s`;
}

function scroller(element: HTMLElement | null) {
  for (let node = element?.parentElement; node; node = node.parentElement)
    if (/auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  return undefined;
}
const END_SLACK = 32;

function useFollowLatest(content: unknown, enabled: boolean) {
  const timeline = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const restoredTop = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const view = enabled ? scroller(timeline.current) : undefined;
    if (!view) return;
    const read = () => {
      const top = view.scrollTop;
      if (restoredTop.current === top) return;
      restoredTop.current = undefined;
      following.current =
        view.scrollHeight - top - view.clientHeight <= END_SLACK;
    };
    view.addEventListener("scroll", read, { passive: true });
    return () => view.removeEventListener("scroll", read);
  }, [enabled]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: content is the change to follow.
  useLayoutEffect(() => {
    const view = enabled && following.current && scroller(timeline.current);
    if (view) view.scrollTop = view.scrollHeight;
  }, [content, enabled]);
  return { timeline, following, restoredTop };
}

type HistoryAnchor = {
  view: HTMLElement;
  candidates: { row: HTMLElement; offset: number }[];
};

class TranscriptTimeline extends Component<{
  scroll: ReturnType<typeof useFollowLatest>;
  partial: boolean;
  focused: boolean;
  children: ReactNode;
}> {
  getSnapshotBeforeUpdate({ partial }: { partial: boolean }) {
    if (!partial || this.props.partial || this.props.focused) return null;
    const { timeline, following } = this.props.scroll;
    const body = timeline.current;
    const view = scroller(body);
    if (!body || !view) return null;
    if (
      following.current &&
      view.scrollHeight - view.scrollTop - view.clientHeight <= END_SLACK
    )
      return null;
    following.current = false;
    const top = view.getBoundingClientRect().top + view.clientTop;
    const header = body
      .closest("[data-transcript]")
      ?.querySelector(":scope > [data-transcript-header]");
    const visibleTop = Math.max(
      top,
      header?.getBoundingClientRect().bottom ?? top,
    );
    const bottom = top + view.clientHeight;
    const visible = (rect: DOMRect) =>
      rect.bottom > visibleTop && rect.top < bottom;
    const turn = [
      ...body.querySelectorAll<HTMLElement>(":scope > article"),
    ].find((article) => visible(article.getBoundingClientRect()));
    if (!turn) return null;
    const candidates: HistoryAnchor["candidates"] = [];
    for (const row of turn.querySelectorAll<HTMLElement>("[data-entry]")) {
      const rect = row.getBoundingClientRect();
      if (rect.top >= bottom) break;
      if (visible(rect)) candidates.push({ row, offset: rect.top - top });
    }
    candidates.push({
      row: turn,
      offset: turn.getBoundingClientRect().top - top,
    });
    return { view, candidates };
  }

  componentDidUpdate(
    _previous: unknown,
    _state: unknown,
    anchor?: HistoryAnchor | null,
  ) {
    const { timeline, restoredTop } = this.props.scroll;
    const body = timeline.current;
    const survivor = anchor?.candidates.find(({ row }) => body?.contains(row));
    if (!anchor || !survivor) return;
    const { view } = anchor;
    const { row, offset } = survivor;
    const top = view.getBoundingClientRect().top + view.clientTop;
    const shift = row.getBoundingClientRect().top - top - offset;
    view.scrollTop += shift;
    restoredTop.current = view.scrollTop;
  }

  render() {
    return (
      <div
        ref={this.props.scroll.timeline}
        className={`text-body ${styles.timeline}`}
      >
        {this.props.children}
      </div>
    );
  }
}

/** Shows the focused entry once it is loaded (and any active filter has cleared),
 * opening enclosing disclosures imperatively so they stay open after focus clears. */
function useShowFocused(
  transcript: Transcript,
  timeline: { current: HTMLDivElement | null },
  following: { current: boolean },
  partial: boolean,
  filter: FilterMode,
) {
  const focus = useContext(TranscriptFocus);
  const entry =
    !partial && focus ? focusedEntry(transcript, focus.events) : undefined;
  useLayoutEffect(() => {
    // Wait for the filter reset to mount the target before scrolling/marking.
    if (!focus || !entry || filter !== "all") return;
    const element = [
      ...(timeline.current?.querySelectorAll<HTMLElement>("[data-entry]") ??
        []),
    ].find((node) => node.dataset.entry === entry);
    if (!element) return;

    for (
      let ancestor = element.parentElement;
      ancestor && ancestor !== timeline.current;
      ancestor = ancestor.parentElement
    ) {
      if (ancestor instanceof HTMLDetailsElement && !ancestor.open) {
        ancestor.open = true;
      }
    }

    const own = <E extends HTMLElement = HTMLElement>(selector: string) =>
      [...element.querySelectorAll<E>(selector)].find(
        (node) => node.closest("[data-entry]") === element,
      );
    const details = element instanceof HTMLDetailsElement ? element : undefined;
    if (details && !details.open) details.open = true;
    const ownSummary =
      details?.querySelector<HTMLElement>(":scope > summary") ?? undefined;

    const surface =
      own("[data-arrival-surface]") ??
      (element.hasAttribute("data-arrival-surface") ? element : undefined) ??
      ownSummary ??
      element;
    for (const marked of timeline.current?.querySelectorAll("[data-arrived]") ??
      [])
      marked.removeAttribute("data-arrived");
    void surface.offsetWidth;
    surface.setAttribute("data-arrived", "");
    const unmark = () => surface.removeAttribute("data-arrived");
    surface.addEventListener("animationend", unmark, { once: true });
    surface.addEventListener("animationcancel", unmark, { once: true });
    following.current = false;

    const header = element
      .closest("[data-transcript]")
      ?.querySelector<HTMLElement>(":scope > [data-transcript-header]");
    element.style.scrollMarginBlockStart = `calc(${header?.offsetHeight ?? 0}px + var(--space-2))`;
    element.scrollIntoView({ block: "start" });
    element.style.removeProperty("scroll-margin-block-start");

    requestAnimationFrame(() => {
      if (!element.isConnected || readerInputs() !== focus.inputs) return;
      const target = ownSummary ?? element;
      if (target === element) element.tabIndex = -1;
      target.focus({ preventScroll: true });
    });
    focus.done();
  }, [focus, entry, timeline, following, filter]);
  return entry;
}

type TurnCounts = Readonly<{
  replies: number;
  edits: number;
  failed: number;
  tools: number;
  thoughts: number;
}>;
const turnCountsCache = new WeakMap<TranscriptTurn, TurnCounts>();
function countsForTurn(turn: TranscriptTurn): TurnCounts {
  const cached = turnCountsCache.get(turn);
  if (cached) return cached;
  const replies = collectMatchingItems(turn.items, "replies").length;
  const edits = collectMatchingItems(turn.items, "edits").length;
  const failedItems = collectMatchingItems(turn.items, "failed").length;
  let tools = 0;
  let thoughts = 0;
  walkItems(turn.items, (item) => {
    if (item.type === "thought") thoughts++;
    if (item.type === "tool") tools++;
  });
  const failed =
    failedItems + (failedItems === 0 && isFailureTurn(turn) ? 1 : 0);
  const counts: TurnCounts = { replies, edits, failed, tools, thoughts };
  turnCountsCache.set(turn, counts);
  return counts;
}

/** Single native disclosure primitive shared by clusters, thoughts, tools,
 * plans, prompt sections, and raw JSON. Owns its own open state once mounted
 * so live updates and cleared focus never collapse what the reader opened. */
function Disclosure({
  entryId,
  dataType,
  dataStatus,
  className,
  summaryClassName,
  bodyClassName,
  summary,
  collapsible = true,
  keepOpenOnCollapse = false,
  initialOpen = false,
  forceOpen = false,
  bulkOpen,
  onOpenChange,
  children,
}: {
  entryId?: string | undefined;
  dataType?: string | undefined;
  dataStatus?: string | undefined;
  className?: string | undefined;
  summaryClassName?: string | undefined;
  bodyClassName?: string | undefined;
  summary: ReactNode | ((open: boolean) => ReactNode);
  /** When false, stays open with a hidden summary so child DOM nodes keep identity across live folding. */
  collapsible?: boolean;
  /** Evaluated when transitioning from flat (`collapsible: false`) to collapsible (`collapsible: true`). */
  keepOpenOnCollapse?: boolean;
  initialOpen?: boolean;
  /** Rising edge only: opens the disclosure without ever closing it when cleared. */
  forceOpen?: boolean;
  /** Explicit user bulk toggle (Summary / Detailed), applied only when `rev` increments. */
  bulkOpen?: Readonly<{ open: boolean; rev: number }> | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [startOpen] = useState(!collapsible || initialOpen);
  const [isOpen, setIsOpen] = useState(startOpen || forceOpen);
  const [visited, setVisited] = useState(startOpen || forceOpen);
  const lastBulkRev = useRef(bulkOpen?.rev ?? 0);
  const prevCollapsible = useRef(collapsible);
  const keepOpenRef = useRef(keepOpenOnCollapse);
  keepOpenRef.current = keepOpenOnCollapse;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  if ((forceOpen || !collapsible) && !visited) setVisited(true);
  if ((forceOpen || !collapsible) && !isOpen) setIsOpen(true);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      prevCollapsible.current = collapsible;
      return;
    }
    if (!prevCollapsible.current && collapsible) {
      const hasFocus =
        document.activeElement instanceof Node &&
        el.contains(document.activeElement);
      const sel = window.getSelection();
      const hasSelection =
        Boolean(sel && !sel.isCollapsed) &&
        Boolean(
          (sel?.anchorNode && el.contains(sel.anchorNode)) ||
            (sel?.focusNode && el.contains(sel.focusNode)),
        );
      const keepOpen = hasFocus || hasSelection || keepOpenRef.current;
      el.open = keepOpen;
      setIsOpen(keepOpen);
      if (keepOpen) setVisited(true);
      onOpenChangeRef.current?.(keepOpen);
    } else if (prevCollapsible.current && !collapsible) {
      el.open = true;
      setIsOpen(true);
      setVisited(true);
    }
    prevCollapsible.current = collapsible;
  }, [collapsible]);

  useLayoutEffect(() => {
    if (forceOpen && ref.current && !ref.current.open) {
      ref.current.open = true;
      setIsOpen(true);
    }
  }, [forceOpen]);

  useLayoutEffect(() => {
    if (!collapsible || !bulkOpen || bulkOpen.rev === lastBulkRev.current)
      return;
    lastBulkRev.current = bulkOpen.rev;
    if (ref.current) {
      ref.current.open = bulkOpen.open;
      setIsOpen(bulkOpen.open);
      if (bulkOpen.open) setVisited(true);
      onOpenChangeRef.current?.(bulkOpen.open);
    }
  }, [bulkOpen, collapsible]);

  return (
    <details
      ref={ref}
      className={
        className ? `${styles.disclosure} ${className}` : styles.disclosure
      }
      data-type={dataType}
      data-entry={entryId}
      data-status={dataStatus}
      open={startOpen || undefined}
      onToggle={(event) => {
        if (!collapsible) return;
        const nextOpen = event.currentTarget.open;
        setIsOpen(nextOpen);
        if (nextOpen) setVisited(true);
        onOpenChange?.(nextOpen);
      }}
    >
      <summary
        className={summaryClassName}
        aria-hidden={collapsible ? undefined : true}
        tabIndex={collapsible ? undefined : -1}
      >
        {typeof summary === "function" ? summary(isOpen) : summary}
      </summary>
      {visited &&
        children &&
        (bodyClassName ? (
          <div className={bodyClassName}>{children}</div>
        ) : (
          children
        ))}
    </details>
  );
}

/** Turn-by-turn transcript of the loaded activity, oldest first, opened at
 * the latest. */
export function ActivityTranscript({
  transcript,
  agentName,
  state,
  before,
  follow = true,
  openConversation,
  agentPicture,
  agentKey,
  community,
}: {
  transcript: Transcript & { partial?: true };
  agentName: string;
  state: (turnId: string) => TurnState | undefined;
  before?: ReactNode;
  follow?: boolean;
  openConversation?: AgentViewProps["openConversation"];
  agentPicture?: string | undefined;
  agentKey?: string;
  community?: string | undefined;
}) {
  const partial = transcript.partial === true;
  const [filter, setFilter] = useState<FilterMode>("all");
  const [density, setDensity] = useState<DensityCommand>({
    mode: "summary",
    rev: 0,
  });
  const scroll = useFollowLatest(transcript, follow);

  const sessionStats = useMemo(() => {
    let replies = 0;
    let edits = 0;
    let failed = 0;
    let totalTools = 0;
    let totalThoughts = 0;
    for (const turn of transcript.turns) {
      const c = countsForTurn(turn);
      replies += c.replies;
      edits += c.edits;
      failed += c.failed;
      totalTools += c.tools;
      totalThoughts += c.thoughts;
    }
    return {
      turns: transcript.turns.length,
      replies,
      edits,
      failed,
      showToolbar:
        totalTools >= 2 ||
        failed > 0 ||
        edits > 0 ||
        (totalTools + totalThoughts >= 2 && transcript.turns.length >= 2) ||
        transcript.turns.length >= 3,
    };
  }, [transcript.turns]);

  // Fall back immediately to All when the current scope has no matches for the active filter.
  const activeFilter: FilterMode =
    (filter === "replies" && sessionStats.replies === 0) ||
    (filter === "edits" && sessionStats.edits === 0) ||
    (filter === "failed" && sessionStats.failed === 0)
      ? "all"
      : filter;

  const focused = useShowFocused(
    transcript,
    scroll.timeline,
    scroll.following,
    partial,
    activeFilter,
  );

  // Reset stored filter when its matches vanish or when a focus target arrives.
  useEffect(() => {
    if ((focused && filter !== "all") || activeFilter !== filter) {
      setFilter("all");
    }
  }, [focused, filter, activeFilter]);

  const agents = useContext(AgentsContext);
  const relay = useSyncExternalStore(
    agents?.subscribe ?? noSubscribe,
    () => (agentKey ? agents?.relay(agentKey) : undefined),
    none,
  );
  const connection = useSyncExternalStore(
    relay?.subscribe ?? noSubscribe,
    relay?.snapshot ?? none,
    none,
  );
  const profiles =
    connection?.status === "ready" ? connection.session.profiles : undefined;
  const poster = agentPicture ? bundledPoster(agentPicture) : undefined;
  const picture = useAvatarPreview(
    poster ? "" : (agentPicture ?? ""),
    community,
    "small",
  );
  const rowContext = useMemo(
    () => ({ picture: poster ?? picture, focused }),
    [poster, picture, focused],
  );

  return (
    <PeopleContext.Provider value={{ profiles, community }}>
      <RowContext.Provider value={rowContext}>
        <TranscriptTimeline
          scroll={scroll}
          partial={partial}
          focused={focused !== undefined}
        >
          {before}
          {sessionStats.showToolbar && (
            <nav className={styles.toolbar} aria-label="Transcript filters">
              <div className={styles.filterGroup}>
                <Button
                  size="xs"
                  variant={activeFilter === "all" ? "subtle" : "outline-subtle"}
                  aria-pressed={activeFilter === "all"}
                  onClick={() => setFilter("all")}
                >
                  All ({sessionStats.turns}{" "}
                  {sessionStats.turns === 1 ? "turn" : "turns"})
                </Button>
                {sessionStats.replies > 0 && (
                  <Button
                    size="xs"
                    variant={
                      activeFilter === "replies" ? "subtle" : "outline-subtle"
                    }
                    aria-pressed={activeFilter === "replies"}
                    onClick={() => setFilter("replies")}
                  >
                    Replies ({sessionStats.replies})
                  </Button>
                )}
                {sessionStats.edits > 0 && (
                  <Button
                    size="xs"
                    variant={
                      activeFilter === "edits" ? "subtle" : "outline-subtle"
                    }
                    aria-pressed={activeFilter === "edits"}
                    onClick={() => setFilter("edits")}
                  >
                    Edits ({sessionStats.edits})
                  </Button>
                )}
                {sessionStats.failed > 0 && (
                  <Button
                    size="xs"
                    variant={
                      activeFilter === "failed"
                        ? "destructive"
                        : "outline-subtle"
                    }
                    aria-pressed={activeFilter === "failed"}
                    onClick={() => setFilter("failed")}
                  >
                    Failures ({sessionStats.failed})
                  </Button>
                )}
              </div>
              <div className={styles.filterGroup}>
                <Button
                  size="xs"
                  variant={
                    density.mode === "summary" ? "subtle" : "outline-subtle"
                  }
                  aria-pressed={density.mode === "summary"}
                  onClick={() =>
                    setDensity((d) => ({ mode: "summary", rev: d.rev + 1 }))
                  }
                >
                  Summary
                </Button>
                <Button
                  size="xs"
                  variant={
                    density.mode === "detailed" ? "subtle" : "outline-subtle"
                  }
                  aria-pressed={density.mode === "detailed"}
                  onClick={() =>
                    setDensity((d) => ({ mode: "detailed", rev: d.rev + 1 }))
                  }
                >
                  Detailed
                </Button>
              </div>
            </nav>
          )}
          {!transcript.turns.length && (
            <p className="text-body text-secondary">
              No turns captured for this scope yet.
            </p>
          )}
          {transcript.turns.map((turn) => (
            <Fragment key={turn.turnId}>
              {(turn.newSession || turn.continued) && (
                <p className={`text-caption ${styles.session}`}>
                  {turn.newSession
                    ? "New session"
                    : "Session continued; earlier turns not shown"}
                </p>
              )}
              <MemoizedTurn
                turn={turn}
                state={
                  turn.endedAt || turn.outcome
                    ? "ended"
                    : (state(turn.turnId) ?? "unknown")
                }
                agentName={agentName}
                openConversation={openConversation}
                filter={activeFilter}
                density={density}
              />
            </Fragment>
          ))}
        </TranscriptTimeline>
      </RowContext.Provider>
    </PeopleContext.Provider>
  );
}

function Turn({
  turn,
  state,
  agentName,
  openConversation,
  filter,
  density,
}: {
  turn: TranscriptTurn;
  state: TurnState;
  agentName: string;
  openConversation?: AgentViewProps["openConversation"];
  filter: FilterMode;
  density: DensityCommand;
}) {
  useClockFormat();
  const { channelId, threadRootId } = turn;
  const openPlace =
    openConversation && channelId && threadRootId !== undefined
      ? () => openConversation(channelId, threadRootId ?? undefined)
      : undefined;

  const { status, label } = useMemo(
    () => turnStatus(turn, state),
    [turn, state],
  );
  const durationMs =
    turn.endedAt && turn.startedAt && turn.endedAt >= turn.startedAt
      ? turn.endedAt - turn.startedAt
      : undefined;
  const editedFiles = useMemo(
    () => summarizeEditedFiles(turn.items),
    [turn.items],
  );
  // Remember which items and clusters the reader explicitly opened so folding,
  // live completion, and splits preserve state without remounting rows.
  const openedIds = useRef(new Set<string>());
  const pinnedStandaloneIds = useRef(new Set<string>());
  const trackOpen = useCallback(
    (id: string, isOpen: boolean, pinStandalone = false) => {
      if (isOpen) {
        openedIds.current.add(id);
        if (pinStandalone) pinnedStandaloneIds.current.add(id);
      } else {
        openedIds.current.delete(id);
      }
    },
    [],
  );
  const openClusterIds = useRef(new Set<string>());
  const trackClusterOpen = useCallback((id: string, isOpen: boolean) => {
    if (isOpen) openClusterIds.current.add(id);
    else openClusterIds.current.delete(id);
  }, []);

  const { headerPrompt, segments: rawSegments } = useMemo(
    () => segmentTurn(turn, pinnedStandaloneIds.current),
    [turn],
  );

  // Preserve unique stable React keys for work clusters across prepends, appends, and splits.
  const clusterKeys = useRef(new Map<string, string>());
  const segments = useMemo(() => {
    const nextMap = new Map<string, string>();
    const usedKeys = new Set<string>();
    const resolved = rawSegments.map((seg) => {
      if (seg.kind !== "work-group") return seg;
      let inherited: string | undefined;
      let prevClusterId: string | undefined;
      for (const item of seg.items) {
        const candidate = clusterKeys.current.get(item.id);
        if (candidate) {
          prevClusterId ??= candidate;
          if (!usedKeys.has(candidate)) {
            inherited = candidate;
            break;
          }
        }
      }
      const stableId = inherited ?? seg.id;
      usedKeys.add(stableId);
      const splitFromOpen =
        !inherited &&
        prevClusterId !== undefined &&
        openClusterIds.current.has(prevClusterId);
      if (splitFromOpen) openClusterIds.current.add(stableId);
      for (const item of seg.items) nextMap.set(item.id, stableId);
      return { ...seg, id: stableId, inheritedOpen: splitFromOpen };
    });
    clusterKeys.current = nextMap;
    return resolved;
  }, [rawSegments]);

  const visibleSegments = useMemo(() => {
    if (filter === "all") return segments;
    return collectMatchingItems(turn.items, filter).map((item) => ({
      kind: "item" as const,
      id: item.id,
      item,
      ...(filter === "replies" ? { isFinalAnswer: true } : {}),
    }));
  }, [segments, turn.items, filter]);

  const clusterBulk = useMemo(
    () => ({ open: density.mode === "detailed", rev: density.rev }),
    [density],
  );

  const turnHasDirectError = filter === "failed" && isFailureTurn(turn);
  if (filter !== "all" && visibleSegments.length === 0 && !turnHasDirectError) {
    return null;
  }

  const hasHeader =
    state !== "working" ||
    Boolean(headerPrompt) ||
    Boolean(openConversation) ||
    turn.config.length > 0 ||
    Boolean(turn.context);

  return (
    <article
      className={styles.turn}
      data-entry={`turn:${turn.turnId}`}
      aria-label={
        known(turn.startedAt) ? `Turn ${time(turn.startedAt)}` : "Turn"
      }
    >
      {hasHeader && (
        <header className={styles.turnHeader} data-status={status}>
          <div className={styles.turnTopRow}>
            <div className={styles.metaCluster}>
              {headerPrompt && <PromptOriginHeader item={headerPrompt} />}
              {state !== "working" && (
                <StatusIndicator
                  status={status}
                  label={label}
                  durationMs={durationMs}
                />
              )}
              {openConversation && (
                <span className="text-caption text-secondary">
                  {openPlace ? (
                    <button
                      type="button"
                      className={referenceStyles.link}
                      onClick={openPlace}
                    >
                      {turn.threadRootId
                        ? `Thread ${turn.threadRootId.slice(0, 8)}`
                        : "Channel"}
                    </button>
                  ) : (
                    "Conversation unknown"
                  )}
                </span>
              )}
            </div>
            <TurnMetaBadges turn={turn} />
          </div>

          {headerPrompt && (
            <PromptBody
              item={headerPrompt}
              initialOpen={openedIds.current.has(headerPrompt.id)}
              bulkOpen={clusterBulk}
              onOpenChange={(open) => trackOpen(headerPrompt.id, open)}
            />
          )}
        </header>
      )}

      {turn.partial && (
        <p className="text-caption text-secondary m-0">
          The start of this turn isn't loaded.
        </p>
      )}

      {editedFiles.length > 0 && (
        <ul className={styles.fileStrip} aria-label="Edited files">
          {editedFiles.map((file) => (
            <li
              key={file.path}
              className={`text-caption ${styles.filePill}`}
              title={file.path}
            >
              <FileCodeIcon size={13} aria-hidden="true" />
              <span className={styles.filePillName}>{file.file}</span>
              {file.added > 0 && (
                <span className={styles.diffAdded}>+{file.added}</span>
              )}
              {file.removed > 0 && (
                <span className={styles.diffRemoved}>-{file.removed}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {visibleSegments.length > 0 && (
        <div className={styles.rail}>
          {visibleSegments.map((segment) =>
            segment.kind === "work-group" ? (
              <WorkCluster
                key={segment.id}
                segment={segment}
                agentName={agentName}
                bulkOpen={clusterBulk}
                openedIds={openedIds}
                trackOpen={trackOpen}
                openClusterIds={openClusterIds}
                trackClusterOpen={trackClusterOpen}
              />
            ) : (
              <ItemView
                key={segment.id}
                item={segment.item}
                agentName={agentName}
                isFinalAnswer={segment.isFinalAnswer}
                initialOpen={
                  openedIds.current.has(segment.item.id) ||
                  (filter === "replies" && segment.item.type === "message")
                }
                bulkOpen={clusterBulk}
                onOpenChange={(open) => trackOpen(segment.item.id, open)}
              />
            ),
          )}
        </div>
      )}

      {turn.error && (
        <p role="note" className={`text-body-sm ${styles.errorNote}`}>
          {turn.error}
        </p>
      )}

      {state === "working" && <LiveWorkingBar turn={turn} />}
    </article>
  );
}

const MemoizedTurn = memo(Turn);

function StatusIndicator({
  status,
  label,
  durationMs,
}: {
  status: "completed" | "failed" | "stopped" | "working" | "unknown";
  label: string;
  durationMs?: number | undefined;
}) {
  const Icon =
    status === "completed"
      ? CheckCircleIcon
      : status === "failed"
        ? XCircleIcon
        : status === "working"
          ? null
          : QuestionIcon;
  return (
    <span className={`text-caption ${styles.statusDot}`} data-status={status}>
      {status === "working" ? (
        <TypingDots size="small" />
      ) : (
        Icon && <Icon size={14} aria-hidden="true" />
      )}
      <span>{label}</span>
      {durationMs !== undefined && durationMs > 0 && (
        <span>· {duration(durationMs)}</span>
      )}
    </span>
  );
}

function TurnMetaBadges({ turn }: { turn: TranscriptTurn }) {
  useClockFormat();
  return (
    <span className={`text-caption ${styles.metaCluster}`}>
      {turn.config.map((cfg) => (
        <Badge key={cfg} tone="neutral">
          {cfg}
        </Badge>
      ))}
      {turn.context && turn.context.size > 0 && (
        <Badge tone="neutral">
          {formatTokens(turn.context.used)} / {formatTokens(turn.context.size)}
        </Badge>
      )}
      {turn.endedAt !== undefined && known(turn.endedAt) && (
        <time
          dateTime={new Date(turn.endedAt).toISOString()}
          title={formatFullTimestamp(turn.endedAt / 1000)}
        >
          {time(turn.endedAt)}
        </time>
      )}
    </span>
  );
}

function LiveWorkingBar({ turn }: { turn: TranscriptTurn }) {
  const activeTool = [...turn.items]
    .reverse()
    .find((i): i is ToolItem => i.type === "tool" && isToolRunning(i));
  const detail = activeTool
    ? (() => {
        const h = humanizeTool(activeTool);
        return h.target ? `${h.verb} ${h.target}` : h.verb;
      })()
    : "";
  return (
    <div className={`text-body-sm ${styles.liveBar}`}>
      <span className={styles.liveLabel} role="status">
        <TypingDots size="small" />
        <ShimmerText>Working</ShimmerText>
      </span>
      {detail && (
        <span
          className={`${styles.mono} ${styles.liveDetail}`}
          title={detail}
          aria-hidden="true"
        >
          {detail}
        </span>
      )}
    </div>
  );
}

function PersonAvatar({
  name,
  pubkey,
}: {
  name: string;
  pubkey?: string | undefined;
}) {
  const { profiles, community } = useContext(PeopleContext);
  const key = pubkey && /^[0-9a-f]{64}$/.test(pubkey) ? pubkey : undefined;
  const generation = useProfileGeneration(profiles);
  useEffect(() => {
    void generation;
    if (key) void profiles?.ensure([key], "background").catch(() => {});
  }, [profiles, key, generation]);
  const profile = useSyncExternalStore(
    profiles?.subscribe ?? noSubscribe,
    () => (key ? profiles?.snapshot().get(key) : undefined),
    none,
  );
  const picture = useAvatarPreview(profile?.picture ?? "", community, "small");
  return (
    <span className={styles.avatarBox}>
      <Avatar src={picture} alt="" fallback={name} size="fill" />
    </span>
  );
}

function CopyTextButton({
  text,
  label = "Copy",
}: {
  text: string;
  label?: string;
}) {
  const feedback = useCopyFeedback({ reportsRefusal: true });
  return (
    <>
      <Button
        size="xs"
        variant="outline-subtle"
        aria-label={label}
        focusableWhenDisabled
        disabled={feedback.pending}
        onClick={(event) => {
          event.stopPropagation();
          void feedback.copy(() => writeClipboardText(text));
        }}
      >
        <CopyLabel
          label={label}
          icon={<CopyIcon size={12} aria-hidden="true" />}
          copied={feedback.copied}
          failed={feedback.failed}
        />
      </Button>
      {feedback.status}
    </>
  );
}

function PromptOriginHeader({
  item,
}: {
  item: Extract<TranscriptItem, { type: "prompt" }>;
}) {
  const origin: PromptOrigin = useMemo(
    () => describePromptOrigin(item),
    [item],
  );
  if (origin.kind === "person" || origin.kind === "request") {
    return (
      <>
        <PersonAvatar name={origin.label} pubkey={item.authorPubkey} />
        <span className="text-label-sm text-primary">{origin.label}</span>
      </>
    );
  }
  const Icon =
    origin.kind === "timer"
      ? ClockIcon
      : origin.kind === "handoff"
        ? ArrowsLeftRightIcon
        : origin.kind === "compaction"
          ? ArrowsInIcon
          : BellIcon;
  return (
    <span className={styles.originBadge}>
      <Icon size={14} aria-hidden="true" />
      <Badge tone="neutral">{origin.label}</Badge>
    </span>
  );
}

function PromptBody({
  item,
  initialOpen = false,
  bulkOpen,
  onOpenChange,
}: {
  item: Extract<TranscriptItem, { type: "prompt" }>;
  initialOpen?: boolean;
  bulkOpen?: Readonly<{ open: boolean; rev: number }> | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const { focused } = useContext(RowContext);
  const isFocused = focused === `item:${item.id}`;
  const origin = useMemo(() => describePromptOrigin(item), [item]);
  return (
    <Disclosure
      entryId={`item:${item.id}`}
      dataType="prompt"
      summaryClassName={`text-body-sm ${styles.stepRow}`}
      bodyClassName={styles.nestedBox}
      initialOpen={initialOpen}
      forceOpen={isFocused}
      bulkOpen={origin.kind === "compaction" ? undefined : bulkOpen}
      onOpenChange={onOpenChange}
      summary={(open) => (
        <>
          <CaretRightIcon
            size={14}
            className={styles.caret}
            aria-hidden="true"
          />
          <span className={`text-secondary ${styles.stepText}`}>
            {open
              ? origin.kind === "person"
                ? "Prompt"
                : origin.label
              : origin.preview}
          </span>
        </>
      )}
    >
      <div className={styles.detailStack}>
        <div className="text-message" data-arrival-surface>
          <PromptText text={item.text} />
        </div>
        {item.sections.length > 1 && (
          <Sections title="Prompt context" sections={item.sections} />
        )}
      </div>
    </Disclosure>
  );
}

function Sections({
  title,
  sections,
  entryId,
}: {
  title: string;
  sections: readonly PromptSection[];
  entryId?: string | undefined;
}) {
  return (
    <Disclosure
      entryId={entryId}
      summaryClassName={`text-caption text-subtle ${styles.stepRow}`}
      bodyClassName={styles.nestedBox}
      summary={
        <>
          <CaretRightIcon
            size={14}
            className={styles.caret}
            aria-hidden="true"
          />
          <FileTextIcon size={14} aria-hidden="true" />
          <span>
            {title} · {sections.length} sections
          </span>
        </>
      }
    >
      {sections.map((section, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: sections are positional, immutable prompt parses.
        <section key={index} className={styles.codePanel}>
          <div className={`text-caption ${styles.codePanelHead}`}>
            <span>{sectionTitle(section.tag)}</span>
          </div>
          <pre className={`${styles.mono} ${styles.pre}`}>{section.body}</pre>
        </section>
      ))}
    </Disclosure>
  );
}

function WorkCluster({
  segment,
  agentName,
  bulkOpen,
  openedIds,
  trackOpen,
  openClusterIds,
  trackClusterOpen,
}: {
  segment: Extract<TurnSegment, { kind: "work-group" }> & {
    inheritedOpen?: boolean;
  };
  agentName: string;
  bulkOpen: Readonly<{ open: boolean; rev: number }>;
  openedIds: { current: Set<string> };
  trackOpen: (id: string, isOpen: boolean, pinStandalone?: boolean) => void;
  openClusterIds: { current: Set<string> };
  trackClusterOpen: (id: string, isOpen: boolean) => void;
}) {
  const { focused } = useContext(RowContext);
  const containsFocused =
    focused !== undefined &&
    segment.items.some((i) => `item:${i.id}` === focused);
  const containsOpened = segment.items.some((i) => openedIds.current.has(i.id));
  const shouldStartOpen =
    containsOpened ||
    bulkOpen.open ||
    Boolean(segment.inheritedOpen) ||
    openClusterIds.current.has(segment.id);
  if (segment.clustered && shouldStartOpen) {
    openClusterIds.current.add(segment.id);
  }

  return (
    <Disclosure
      className={segment.clustered ? styles.cluster : styles.flatRun}
      summaryClassName={
        segment.clustered
          ? `text-body-sm ${styles.clusterHead}`
          : styles.hiddenSummary
      }
      bodyClassName={
        segment.clustered ? styles.clusterBody : styles.flatRunBody
      }
      collapsible={segment.clustered}
      keepOpenOnCollapse={
        containsOpened ||
        containsFocused ||
        bulkOpen.open ||
        openClusterIds.current.has(segment.id)
      }
      initialOpen={shouldStartOpen}
      forceOpen={containsFocused}
      bulkOpen={bulkOpen}
      onOpenChange={(open) => trackClusterOpen(segment.id, open)}
      summary={
        segment.clustered ? (
          <>
            <CaretRightIcon
              size={14}
              className={styles.caret}
              aria-hidden="true"
            />
            <span className={`text-primary ${styles.clusterText}`}>
              {segment.summary}
            </span>
            {segment.hasFailure && <Badge tone="danger">Failed</Badge>}
            {segment.durationMs !== undefined && segment.durationMs > 0 && (
              <span className={`text-caption ${styles.stepMeta}`}>
                {duration(segment.durationMs)}
              </span>
            )}
          </>
        ) : null
      }
    >
      {segment.items.map((item) => (
        <ItemView
          key={item.id}
          item={item}
          agentName={agentName}
          initialOpen={openedIds.current.has(item.id)}
          onOpenChange={(open) =>
            trackOpen(
              item.id,
              open,
              item.type === "tool" && isToolRunning(item),
            )
          }
        />
      ))}
    </Disclosure>
  );
}

function ItemView({
  item,
  agentName,
  isFinalAnswer = true,
  initialOpen = false,
  bulkOpen,
  onOpenChange,
}: {
  item: TranscriptItem;
  agentName: string;
  isFinalAnswer?: boolean | undefined;
  initialOpen?: boolean;
  bulkOpen?: Readonly<{ open: boolean; rev: number }> | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  useClockFormat();
  const { picture: avatarSource, focused } = useContext(RowContext);
  const isFocused = focused === `item:${item.id}`;

  switch (item.type) {
    case "system":
      return (
        <Sections
          title="System prompt"
          sections={item.sections}
          entryId={`item:${item.id}`}
        />
      );

    case "prompt":
      return (
        <div className={styles.promptCard} data-type="prompt">
          <div className={styles.cardHead}>
            <PromptOriginHeader item={item} />
            {item.steer && <Badge tone="warning">Steer</Badge>}
          </div>
          <PromptBody
            item={item}
            initialOpen={initialOpen}
            bulkOpen={bulkOpen}
            onOpenChange={onOpenChange}
          />
        </div>
      );

    case "thought": {
      const preview = stripMarkdownPreview(item.text, 120) || "Thinking";
      return (
        <Disclosure
          entryId={`item:${item.id}`}
          dataType="thought"
          summaryClassName={`text-body-sm ${styles.stepRow}`}
          bodyClassName={styles.nestedBox}
          initialOpen={initialOpen}
          forceOpen={isFocused}
          onOpenChange={onOpenChange}
          summary={
            <>
              <CaretRightIcon
                size={14}
                className={styles.caret}
                aria-hidden="true"
              />
              <BulbIcon size={15} aria-label="Thought" />
              <span className={`text-secondary ${styles.stepText}`}>
                {preview}
              </span>
              {known(item.at) && (
                <span className={`text-caption ${styles.stepMeta}`}>
                  <time
                    dateTime={new Date(item.at).toISOString()}
                    title={formatFullTimestamp(item.at / 1000)}
                  >
                    {time(item.at)}
                  </time>
                </span>
              )}
            </>
          }
        >
          <Reply text={item.text} />
        </Disclosure>
      );
    }

    case "tool":
      return (
        <ToolRow
          item={item}
          agentName={agentName}
          initialOpen={initialOpen}
          forceOpen={isFocused}
          onOpenChange={onOpenChange}
        />
      );

    case "plan": {
      const done = item.entries.filter((e) => e.status === "completed").length;
      return (
        <Disclosure
          entryId={`item:${item.id}`}
          dataType="plan"
          className={styles.cluster}
          summaryClassName={`text-body-sm ${styles.clusterHead}`}
          bodyClassName={styles.clusterBody}
          initialOpen={initialOpen}
          forceOpen={isFocused}
          bulkOpen={bulkOpen}
          onOpenChange={onOpenChange}
          summary={
            <>
              <CaretRightIcon
                size={14}
                className={styles.caret}
                aria-hidden="true"
              />
              <ListChecksIcon size={15} aria-hidden="true" />
              <span className="text-primary">Plan</span>
              <span className="text-caption text-subtle">
                {done}/{item.entries.length} completed
              </span>
            </>
          }
        >
          <ul className={`text-body-sm ${styles.planList}`} aria-label="Plan">
            {item.entries.map((entry, idx) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: positional plan entries
                key={idx}
                className={styles.planRow}
                data-status={entry.status}
              >
                <span
                  className={
                    entry.status === "completed"
                      ? "text-success"
                      : "text-subtle"
                  }
                >
                  {entry.status === "completed" ? "✓" : "○"}
                </span>
                <span>{entry.content}</span>
              </li>
            ))}
          </ul>
        </Disclosure>
      );
    }

    case "message": {
      const preview = stripMarkdownPreview(item.text, 160);
      if (!isFinalAnswer) {
        return (
          <Disclosure
            entryId={`item:${item.id}`}
            dataType="message"
            summaryClassName={`text-body-sm ${styles.stepRow}`}
            bodyClassName={styles.nestedBox}
            initialOpen={initialOpen}
            forceOpen={isFocused}
            bulkOpen={bulkOpen}
            onOpenChange={onOpenChange}
            summary={
              <>
                <CaretRightIcon
                  size={14}
                  className={styles.caret}
                  aria-hidden="true"
                />
                <span className={`text-secondary ${styles.stepText}`}>
                  {preview || agentName}
                </span>
                {known(item.at) && (
                  <span className={`text-caption ${styles.stepMeta}`}>
                    <time
                      dateTime={new Date(item.at).toISOString()}
                      title={formatFullTimestamp(item.at / 1000)}
                    >
                      {time(item.at)}
                    </time>
                  </span>
                )}
              </>
            }
          >
            <div className="text-body-sm" data-arrival-surface>
              <Reply text={item.text} />
            </div>
          </Disclosure>
        );
      }
      return (
        <Disclosure
          entryId={`item:${item.id}`}
          dataType="message"
          className={styles.answerCard}
          summaryClassName={styles.answerSummary}
          bodyClassName={styles.answerBody}
          initialOpen={initialOpen}
          forceOpen={isFocused}
          bulkOpen={bulkOpen}
          onOpenChange={onOpenChange}
          summary={(open) => (
            <>
              <span className={styles.cardHead}>
                <CaretRightIcon
                  size={14}
                  className={styles.caret}
                  aria-hidden="true"
                />
                <span className={styles.avatarBox}>
                  <Avatar
                    src={avatarSource}
                    alt=""
                    fallback={agentName}
                    size="fill"
                    shape="squircle"
                  />
                </span>
                <span className="text-label-sm text-primary">{agentName}</span>
                {item.posted && <Badge tone="success">Posted</Badge>}
                {known(item.at) && (
                  <time
                    className="text-caption text-subtle"
                    style={{ marginInlineStart: "auto" }}
                    dateTime={new Date(item.at).toISOString()}
                    title={formatFullTimestamp(item.at / 1000)}
                  >
                    {time(item.at)}
                  </time>
                )}
              </span>
              {!open && preview && (
                <span className={`text-body-sm ${styles.answerPreview}`}>
                  {preview}
                </span>
              )}
            </>
          )}
        >
          <div className="text-message" data-arrival-surface>
            <Reply text={item.text} />
          </div>
        </Disclosure>
      );
    }

    case "status":
      return (
        <div
          className={`text-caption text-subtle ${styles.stepRow}`}
          data-type="status"
          data-entry={`item:${item.id}`}
        >
          <DotsThreeIcon size={14} aria-hidden="true" />
          <span>{item.text}</span>
        </div>
      );
  }
}

/** Unified tool row for routine, edit, and failed tools so status transitions
 * (e.g. running -> failed) preserve the exact `<details>` element and open state. */
function ToolRow({
  item,
  agentName,
  initialOpen,
  forceOpen,
  onOpenChange,
}: {
  item: ToolItem;
  agentName: string;
  initialOpen: boolean;
  forceOpen: boolean;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  useClockFormat();
  const h = useMemo(() => humanizeTool(item), [item]);
  const ownFailed = isToolOwnFailure(item);
  const isEdit = item.kind === "edit";
  const failedKids = countFailedChildren(item);
  const statusLabel = STATUS_BADGE[item.status];
  const failure = useMemo(
    () => (ownFailed ? extractFailureSummary(item) : undefined),
    [ownFailed, item],
  );
  const diff = useMemo(
    () => (isEdit ? computeDiffSummary(item) : undefined),
    [isEdit, item],
  );
  const elapsed =
    item.completedAt !== undefined && item.completedAt > item.at
      ? item.completedAt - item.at
      : undefined;
  const Icon = ownFailed ? WarningCircleIcon : (ICONS[item.kind] ?? WrenchIcon);

  const cardClass = ownFailed
    ? styles.failureCard
    : isEdit
      ? styles.editCard
      : undefined;
  const summaryClass = ownFailed
    ? `text-body-sm ${styles.failureSummary}`
    : isEdit
      ? `text-body-sm ${styles.clusterHead}`
      : `text-body-sm ${styles.stepRow}`;
  const bodyClass = ownFailed || isEdit ? styles.clusterBody : styles.nestedBox;

  const headerLine = (
    <>
      <CaretRightIcon size={14} className={styles.caret} aria-hidden="true" />
      <Icon
        size={15}
        aria-hidden="true"
        className={
          ownFailed
            ? "text-danger"
            : isToolRunning(item)
              ? "text-accent"
              : "text-secondary"
        }
      />
      <span className={styles.stepText}>
        <span
          className={
            ownFailed
              ? "text-danger"
              : isEdit
                ? "text-secondary"
                : "text-primary"
          }
        >
          {h.verb}
        </span>
        {h.target && (
          <>
            {" "}
            <span
              className={
                item.kind === "execute"
                  ? `${styles.mono} ${ownFailed ? "text-danger" : "text-secondary"}`
                  : isEdit
                    ? "text-primary"
                    : "text-secondary"
              }
            >
              {h.target}
            </span>
          </>
        )}
        {failedKids > 0 && (
          <span className="text-danger">
            {" "}
            · {failedKids} failed {failedKids === 1 ? "call" : "calls"}
          </span>
        )}
      </span>
      {h.cwd && (
        <span className={`text-caption ${styles.cwdTag}`} title={h.cwd}>
          {h.cwd}
        </span>
      )}
      {item.permission && (
        <span
          className="text-caption text-secondary"
          title={`Permission options: ${item.permission.options.join(", ")}`}
        >
          <ShieldIcon size={13} aria-hidden="true" />{" "}
          {item.permission.outcome ?? "Permission requested"}
        </span>
      )}
      {diff && (diff.added > 0 || diff.removed > 0) && (
        <span className={`text-caption ${styles.diffCounts}`}>
          {diff.added > 0 && (
            <span className={styles.diffAdded}>+{diff.added}</span>
          )}
          {diff.removed > 0 && (
            <span className={styles.diffRemoved}>-{diff.removed}</span>
          )}
        </span>
      )}
      {statusLabel &&
        !(item.status === "failed" && failure?.exitCode !== undefined) && (
          <Badge tone={ownFailed ? "danger" : "neutral"}>{statusLabel}</Badge>
        )}
      {failure?.exitCode !== undefined && (
        <span className={`text-caption ${styles.exitTag}`}>
          exit {failure.exitCode}
        </span>
      )}
      {(elapsed !== undefined || known(item.at)) && (
        <span className={`text-caption ${styles.stepMeta}`}>
          {elapsed !== undefined && <span>{duration(elapsed)}</span>}
          {known(item.at) && (
            <time
              dateTime={new Date(item.at).toISOString()}
              title={formatFullTimestamp(item.at / 1000)}
            >
              {time(item.at)}
            </time>
          )}
        </span>
      )}
    </>
  );

  return (
    <Disclosure
      entryId={`item:${item.id}`}
      dataType="tool"
      dataStatus={item.status}
      className={cardClass}
      summaryClassName={summaryClass}
      bodyClassName={bodyClass}
      initialOpen={initialOpen}
      forceOpen={forceOpen}
      onOpenChange={onOpenChange}
      summary={
        ownFailed ? (
          <>
            <span className={styles.failureTop}>{headerLine}</span>
            {failure?.excerpt && (
              <span className={`${styles.mono} ${styles.failureExcerptLine}`}>
                {failure.excerpt}
              </span>
            )}
          </>
        ) : (
          headerLine
        )
      }
    >
      <ToolDetailBody item={item} agentName={agentName} />
    </Disclosure>
  );
}

function ToolInput({ text }: { text: string }) {
  const content: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(/\btools\.[A-Za-z_$][\w$]*(?=\s*\()/g)) {
    content.push(
      text.slice(end, match.index),
      <span key={match.index} className="text-accent">
        {match[0]}
      </span>,
    );
    end = match.index + match[0].length;
  }
  content.push(text.slice(end));
  return <pre className={`${styles.mono} ${styles.pre}`}>{content}</pre>;
}

function DiffBlock({ diff }: { diff: ParsedDiff }) {
  const rawPatch = useMemo(
    () =>
      diff.lines
        .map((l) =>
          l.kind === "add"
            ? `+ ${l.text}`
            : l.kind === "remove"
              ? `- ${l.text}`
              : `  ${l.text}`,
        )
        .join("\n"),
    [diff.lines],
  );
  return (
    <figure className={styles.diffPanel}>
      <figcaption className={`text-caption ${styles.diffHead}`}>
        <span className={styles.diffPath} title={diff.path}>
          <FileCodeIcon size={14} aria-hidden="true" />
          <span className={styles.diffFileName}>{diff.file}</span>
          {diff.dir && <span className={styles.diffDirName}>{diff.dir}</span>}
          {diff.isNew && <Badge tone="success">New</Badge>}
        </span>
        <span className={styles.diffCounts}>
          {diff.added > 0 && (
            <span className={styles.diffAdded}>+{diff.added}</span>
          )}
          {diff.removed > 0 && (
            <span className={styles.diffRemoved}>-{diff.removed}</span>
          )}
          <CopyTextButton text={rawPatch} label="Copy diff" />
        </span>
      </figcaption>
      <div className={`${styles.mono} ${styles.diffBody}`}>
        {diff.lines.map((line, idx) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: positional immutable diff lines
            key={idx}
            className={styles.diffLine}
            data-kind={line.kind}
            data-numbered={diff.hasLineNumbers || undefined}
          >
            {diff.hasLineNumbers && (
              <>
                <span className={styles.diffNum}>{line.oldLine ?? ""}</span>
                <span className={styles.diffNum}>{line.newLine ?? ""}</span>
              </>
            )}
            <span className={styles.diffSign}>
              {line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}
            </span>
            <span>{line.text}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

/** Lossless raw details for any tool call: full command/title/path, input, diffs, output, nested children. */
function ToolDetailBody({
  item,
  agentName,
}: {
  item: ToolItem;
  agentName: string;
}) {
  const diffSummary = useMemo(() => computeDiffSummary(item), [item]);
  const humanized = useMemo(() => humanizeTool(item), [item]);
  const elapsed =
    item.completedAt !== undefined && item.completedAt > item.at
      ? item.completedAt - item.at
      : undefined;

  const redundantCommandInput = useMemo(() => {
    if (!item.input || item.input === "{}") return true;
    try {
      const parsed = JSON.parse(item.input) as Record<string, unknown>;
      const keys = Object.keys(parsed);
      return (
        keys.length === 1 &&
        keys[0] === "command" &&
        typeof parsed.command === "string" &&
        item.title.includes(parsed.command)
      );
    } catch {
      return false;
    }
  }, [item.input, item.title]);

  // Show the raw title whenever summarizing shortened or renamed it, so full
  // commands, search queries, paths and line ranges are always reachable.
  const displayedSummary = humanized.target
    ? `${humanized.verb} ${humanized.target}`
    : humanized.verb;
  const showRawTitle =
    Boolean(item.title) &&
    (!diffSummary.hunks.length || item.kind !== "edit") &&
    (item.kind === "execute" ||
      item.title.includes("\n") ||
      Boolean(buzzToolTitle(item)) ||
      Boolean(humanized.rawName) ||
      item.title.trim() !== displayedSummary);

  return (
    <div className={styles.detailStack}>
      {showRawTitle && (
        <section className={styles.codePanel}>
          <div className={`text-caption ${styles.codePanelHead}`}>
            <span>
              {humanized.rawName
                ? `Raw tool: ${humanized.rawName}`
                : item.kind === "execute"
                  ? "Full command"
                  : "Call title"}
              {elapsed !== undefined ? ` · ${duration(elapsed)}` : ""}
            </span>
            <CopyTextButton
              text={item.title}
              label={item.kind === "execute" ? "Copy command" : "Copy title"}
            />
          </div>
          <pre className={`${styles.mono} ${styles.pre}`}>{item.title}</pre>
        </section>
      )}

      {item.paths.length > 0 && !item.input && !diffSummary.hunks.length && (
        <section className={styles.codePanel}>
          <div className={`text-caption ${styles.codePanelHead}`}>
            <span>Path</span>
            <CopyTextButton text={item.paths.join("\n")} label="Copy path" />
          </div>
          <pre className={`${styles.mono} ${styles.pre}`}>
            {item.paths.join("\n")}
          </pre>
        </section>
      )}

      {item.permission && (
        <div className={`text-caption ${styles.metaCluster}`}>
          <ShieldIcon size={14} aria-hidden="true" />
          <span>
            Permission: {item.permission.outcome ?? "Requested"} (
            {item.permission.options.join(", ")})
          </span>
        </div>
      )}

      {diffSummary.hunks.map((hunk, idx) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: positional diff hunks
        <DiffBlock key={idx} diff={hunk} />
      ))}

      {item.output && (
        <section className={styles.codePanel}>
          <div className={`text-caption ${styles.codePanelHead}`}>
            <span>Output</span>
            <CopyTextButton text={item.output} label="Copy output" />
          </div>
          <pre className={`${styles.mono} ${styles.pre}`}>{item.output}</pre>
        </section>
      )}

      {item.input && item.input !== "{}" && !redundantCommandInput && (
        <section className={styles.codePanel}>
          <div className={`text-caption ${styles.codePanelHead}`}>
            <span>Input</span>
            <CopyTextButton text={item.input} label="Copy input" />
          </div>
          <ToolInput text={item.input} />
        </section>
      )}

      {item.input && redundantCommandInput && item.input !== "{}" && (
        <Disclosure
          summaryClassName={`text-caption text-subtle ${styles.stepRow}`}
          summary={
            <>
              <CaretRightIcon
                size={12}
                className={styles.caret}
                aria-hidden="true"
              />
              <span>Raw JSON input</span>
            </>
          }
        >
          <section className={styles.codePanel}>
            <ToolInput text={item.input} />
          </section>
        </Disclosure>
      )}

      {item.truncated && (
        <p className="text-caption text-secondary m-0">
          Part of this tool call was too large and was elided by the agent.
        </p>
      )}

      {item.children && item.children.length > 0 && (
        <div className={styles.nestedBox}>
          <p className="text-caption text-secondary m-0">
            {item.childrenLabel || "Calls recorded during this script"}
          </p>
          {item.children.map((child) => (
            <ItemView key={child.id} item={child} agentName={agentName} />
          ))}
        </div>
      )}
    </div>
  );
}

const REPLY_PROFILE: MarkdownProfile = {
  syntax: [remarkGfm],
  transforms: [],
  html: "literal",
};
const PROMPT_PROFILE: MarkdownProfile = {
  syntax: [remarkGfm, remarkBreaks],
  transforms: [],
  html: "literal",
};
const CAPABILITIES = { copy: true };

/** Prompts preserve single line breaks and raw literal text verbatim. */
function PromptText({ text }: { text: string }) {
  const bounded = useMemo(
    () =>
      !/^\s*<[a-z][a-z0-9-]*(?:\s[^>]*)?>/i.test(text) &&
      fitsDocumentRenderBudget(text, PROMPT_PROFILE),
    [text],
  );
  if (!bounded) return <p className={`m-0 ${styles.plain}`}>{text}</p>;
  return (
    <MarkdownDocument
      content={text}
      profile={PROMPT_PROFILE}
      components={sharedComponents}
      capabilities={CAPABILITIES}
      scale="message"
      className={styles.markdown}
    />
  );
}

/** Agent replies and thoughts are Markdown; remote images stay unloaded. */
function Reply({ text }: { text: string }) {
  const bounded = useMemo(
    () => fitsDocumentRenderBudget(text, REPLY_PROFILE),
    [text],
  );
  if (!bounded) return <div className={styles.plain}>{text}</div>;
  return (
    <MarkdownDocument
      content={text}
      profile={REPLY_PROFILE}
      components={sharedComponents}
      capabilities={CAPABILITIES}
      scale="message"
      className={styles.markdown}
    />
  );
}
