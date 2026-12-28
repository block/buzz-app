import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { writeClipboardText } from "../../shared/clipboard";
import { useClockFormat } from "../../shared/clock-preference";
import { CopyLabel, useCopyFeedback } from "../../shared/CopyFeedback";
import { formatFullTimestamp, formatTime } from "../../shared/datetime";
import {
  CaretRightIcon,
  CopyIcon,
} from "../../shared/design-system/icons/index";
import { Button } from "../../shared/design-system/ui/Button";
import styles from "./ActivityTranscript.module.css";
import {
  DEFAULT_TRANSCRIPT_VIEW,
  type TranscriptChoice,
} from "./transcript-view";

/** Whether the host engine supports CSS scroll anchoring (`overflow-anchor`). */
const supportsScrollAnchoring = () =>
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("overflow-anchor", "auto");

/** The nearest ancestor that scrolls, which the host supplies. */
export function scroller(element: HTMLElement | null) {
  for (let node = element?.parentElement; node; node = node.parentElement)
    if (/auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  return undefined;
}

/** Zero, non-finite and out-of-range times are unknown: show nothing rather
 * than 1970 or a formatter throw. */
export const known = (at: number) =>
  !!at && !Number.isNaN(new Date(at).getTime());
export const time = (at: number) => formatTime(at / 1000);

export function duration(ms: number) {
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return secs ? `${mins}m ${secs}s` : `${mins}m`;
}

export function Caret() {
  return (
    <CaretRightIcon size={14} className={styles.caret} aria-hidden="true" />
  );
}

export function Stamp({
  at,
  className,
}: {
  at: number;
  className?: string | undefined;
}) {
  useClockFormat();
  if (!known(at)) return null;
  return (
    <time
      className={className}
      dateTime={new Date(at).toISOString()}
      title={formatFullTimestamp(at / 1000)}
    >
      {time(at)}
    </time>
  );
}

export function DiffCounts({
  added,
  removed,
}: {
  added: number;
  removed: number;
}) {
  if (added <= 0 && removed <= 0) return null;
  return (
    <span className={`text-caption ${styles.diffCounts}`}>
      {added > 0 && <span className={styles.diffAdded}>+{added}</span>}
      {removed > 0 && <span className={styles.diffRemoved}>-{removed}</span>}
    </span>
  );
}

export function CopyTextButton({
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

export function CodePanel({
  title,
  copyText,
  copyLabel,
  children,
}: {
  title: ReactNode;
  copyText?: string | undefined;
  copyLabel?: string | undefined;
  children: ReactNode;
}) {
  return (
    <section className={styles.codePanel}>
      <div className={`text-caption ${styles.codePanelHead}`}>
        <span>{title}</span>
        {copyText !== undefined && (
          <CopyTextButton text={copyText} label={copyLabel ?? "Copy"} />
        )}
      </div>
      {children}
    </section>
  );
}

/** What a tool left without a result shows once its turn is over; undefined
 * while it may still be running. */
export const NoResultLabel = createContext<string | undefined>(undefined);

/** The reader's last choice to show or fold every reply and person's prompt;
 * each choice is a new object. */
export const RepliesShown = createContext<{ open: boolean } | undefined>(
  undefined,
);

/** Active device-wide transcript view choice and latest-scroll callback. */
export const TranscriptViewContext = createContext<{
  choice: TranscriptChoice;
  followLatest(): void;
}>({
  choice: { view: DEFAULT_TRANSCRIPT_VIEW },
  followLatest: () => {},
});

/** Single native disclosure primitive shared by clusters, thoughts, tools,
 * plans, prompts, answers, quiet turns, and raw JSON. Owns its DOM open state
 * once mounted, mounts children lazily on first open (or when near the viewport
 * for bulk-expanded tools), and unmounts them when closed only when
 * `unmountOnClose` is set (used by work clusters and quiet turns so collapsed
 * groups pay zero render cost on live updates). */
export function Disclosure({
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
  viewOpen,
  lazyWhenBulkOpen = false,
  forceOpen = false,
  unmountOnClose = false,
  isReply = false,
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
  /** Whether the active transcript view opens this row. Undefined leaves this
   * disclosure unaffected by view-menu changes. */
  viewOpen?: boolean | undefined;
  /** Defer mounting children until near the viewport when opened by a bulk view. */
  lazyWhenBulkOpen?: boolean;
  /** Rising edge only: opens the disclosure without closing it when cleared. */
  forceOpen?: boolean;
  /** Unmount children whenever closed (used by work clusters and quiet turns). */
  unmountOnClose?: boolean;
  /** Opens and folds with `RepliesShown`. */
  isReply?: boolean;
  onOpenChange?: ((open: boolean) => void) | undefined;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const replies = useContext(RepliesShown);
  const { choice, followLatest } = useContext(TranscriptViewContext);
  const followsView = viewOpen !== undefined;
  const targetViewOpen = viewOpen === true;
  const lazy = lazyWhenBulkOpen && typeof IntersectionObserver !== "undefined";

  const [startOpen] = useState(
    !collapsible ||
      initialOpen ||
      targetViewOpen ||
      (isReply && replies?.open === true),
  );
  const [isOpen, setIsOpen] = useState(startOpen || forceOpen);
  const [drawn, setDrawn] = useState(
    forceOpen || (startOpen && (!lazy || initialOpen)),
  );
  const [wasForced, setWasForced] = useState(forceOpen);
  const [lastReplies, setLastReplies] = useState(replies);
  const [lastChoice, setLastChoice] = useState(choice);
  const appliedReplies = useRef(replies);
  const appliedChoice = useRef(choice);
  const prevCollapsible = useRef(collapsible);
  // A `<details open>` fires a native `toggle` on mount; mark it programmatic
  // so bulk-expanded rows don't bypass IntersectionObserver or pin themselves.
  const programmaticOpen = useRef<boolean | undefined>(
    startOpen ? true : undefined,
  );
  const preDraw = useRef<{ view: HTMLElement; height: number } | undefined>(
    undefined,
  );
  const keepOpenRef = useRef(keepOpenOnCollapse);
  keepOpenRef.current = keepOpenOnCollapse;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  if (choice !== lastChoice) {
    setLastChoice(choice);
    if (followsView) {
      const nextOpen = !collapsible || targetViewOpen;
      setIsOpen(nextOpen);
      if (nextOpen && !lazy) setDrawn(true);
    }
  }
  if (replies !== lastReplies) {
    setLastReplies(replies);
    if (isReply && replies) {
      setIsOpen(replies.open);
      if (replies.open) setDrawn(true);
    }
  }
  if (forceOpen !== wasForced) setWasForced(forceOpen);
  const opens = (forceOpen && !wasForced) || !collapsible;
  if (opens && !isOpen) setIsOpen(true);
  if (opens && !drawn && (!lazy || forceOpen)) setDrawn(true);

  const setOpenDom = useCallback(
    (el: HTMLDetailsElement, nextOpen: boolean) => {
      if (el.open === nextOpen) return;
      programmaticOpen.current = nextOpen;
      el.open = nextOpen;
    },
    [],
  );

  useLayoutEffect(() => {
    const el = ref.current;
    const isChoiceChange = followsView && appliedChoice.current !== choice;
    appliedChoice.current = choice;
    if (!el) {
      prevCollapsible.current = collapsible;
      return;
    }
    if (isChoiceChange) {
      setOpenDom(el, !collapsible || targetViewOpen);
    } else if (!prevCollapsible.current && collapsible) {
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
      const readerKeepOpen = hasFocus || hasSelection || keepOpenRef.current;
      const keepOpen = readerKeepOpen || targetViewOpen;
      setOpenDom(el, keepOpen);
      setIsOpen(keepOpen);
      if (keepOpen && (!lazy || readerKeepOpen)) setDrawn(true);
      onOpenChangeRef.current?.(readerKeepOpen);
    } else if (prevCollapsible.current && !collapsible) {
      setOpenDom(el, true);
      setIsOpen(true);
      if (!lazy) setDrawn(true);
    }
    prevCollapsible.current = collapsible;
  }, [collapsible, followsView, choice, targetViewOpen, lazy, setOpenDom]);

  useLayoutEffect(() => {
    if (appliedReplies.current === replies) return;
    appliedReplies.current = replies;
    if (isReply && replies && ref.current)
      setOpenDom(ref.current, replies.open);
  }, [isReply, replies, setOpenDom]);

  useLayoutEffect(() => {
    if (forceOpen && ref.current && !ref.current.open) {
      // Leave `programmaticOpen` unset so the native `toggle` records this
      // focused disclosure as opened by the reader before focus clears.
      ref.current.open = true;
      setIsOpen(true);
      setDrawn(true);
    }
  }, [forceOpen]);

  const waiting = isOpen && !drawn;
  useEffect(() => {
    const el = ref.current;
    if (!waiting || !lazy || !el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        // Engines with native scroll anchoring already hold the reader's place;
        // compensating manually on top of them double-shifts scrollTop.
        if (!supportsScrollAnchoring()) {
          const view = scroller(el);
          if (view) {
            const rect = el.getBoundingClientRect();
            const viewTop = view.getBoundingClientRect().top + view.clientTop;
            if (rect.bottom < viewTop) {
              preDraw.current = { view, height: rect.height };
            }
          }
        }
        setDrawn(true);
      },
      { root: scroller(el) ?? null, rootMargin: "100% 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [waiting, lazy]);

  // A body drawn late either adjusts scroll when above the view or keeps
  // the latest step pinned for a reader at the end.
  useLayoutEffect(() => {
    if (!drawn || !lazy) return;
    const saved = preDraw.current;
    preDraw.current = undefined;
    if (saved && ref.current) {
      const delta = ref.current.getBoundingClientRect().height - saved.height;
      if (delta !== 0) saved.view.scrollTop += delta;
      return;
    }
    followLatest();
  }, [drawn, lazy, followLatest]);

  const showChildren = unmountOnClose ? isOpen && drawn : drawn;

  return (
    <details
      ref={ref}
      className={
        className ? `${styles.disclosure} ${className}` : styles.disclosure
      }
      data-type={dataType}
      data-entry={entryId}
      data-status={dataStatus}
      data-reply={isReply || undefined}
      open={startOpen || undefined}
      onToggle={(event) => {
        const nextOpen = event.currentTarget.open;
        if (programmaticOpen.current === nextOpen) {
          programmaticOpen.current = undefined;
          return;
        }
        programmaticOpen.current = undefined;
        if (!collapsible) return;
        setIsOpen(nextOpen);
        if (nextOpen) setDrawn(true);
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
      {showChildren &&
        children &&
        (bodyClassName ? (
          <div className={bodyClassName}>{children}</div>
        ) : (
          children
        ))}
    </details>
  );
}
