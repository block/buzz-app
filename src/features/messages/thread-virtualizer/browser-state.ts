import { behindModal } from "../../../shared/design-system/overlayLayer";
import type { ThreadGeometry } from "./geometry";
import { ownerElement } from "./landmark";

const EDITABLE_SELECTOR =
  'input, textarea, [contenteditable]:not([contenteditable="false"])';

const FOLLOW_PAUSE_ATTRIBUTES = [
  "aria-modal",
  "aria-hidden",
  "inert",
  "hidden",
  "open",
  "aria-expanded",
  "aria-haspopup",
  "data-open",
  "data-closed",
  "data-popup-open",
  "data-ending-style",
];

function isEditable(node: Node | null): boolean {
  const el = node instanceof Element ? node : node?.parentElement;
  return !!el?.closest(EDITABLE_SELECTOR);
}

/**
 * Monitors native scroll motion and settles after 150ms of quiet plus 2
 * stationary animation frames, with a 500ms watchdog at scroll edges.
 * A held primary pointer, active touch, or changing scrollTop vetoes settlement.
 */
export function watchThreadMotion(
  pane: HTMLElement,
  input: (upward?: boolean) => void,
  settle: (generation: number) => void,
  signal: AbortSignal,
): (intent: number) => void {
  let wheel = 0;
  let offset = 0;
  let timer = 0;
  let raf = 0;
  let touches = 0;
  let pending = false;
  let generation = 0;
  const pointers = new Set<number>();

  const delay = () => {
    const edge =
      pane.scrollTop <= 0 ||
      pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 1;
    const deadline = Math.max(wheel, offset) + 150;
    return (
      (edge ? Math.min(deadline, offset + 500) : deadline) - performance.now()
    );
  };

  const check = () => {
    if (
      timer ||
      raf ||
      !pending ||
      pointers.size ||
      touches ||
      signal.aborted
    ) {
      return;
    }
    timer = window.setTimeout(
      () => {
        timer = 0;
        if (signal.aborted) return;
        if (delay() > 0 || pointers.size || touches) return check();
        raf = requestAnimationFrame(() => {
          if (signal.aborted) {
            raf = 0;
            return;
          }
          const before = pane.scrollTop;
          const started = generation;
          raf = requestAnimationFrame(() => {
            raf = 0;
            if (signal.aborted) return;
            if (pane.scrollTop !== before) offset = performance.now();
            if (
              started !== generation ||
              delay() > 0 ||
              pointers.size ||
              touches
            ) {
              return check();
            }
            pending = false;
            settle(started);
          });
        });
      },
      Math.max(0, Math.ceil(delay())),
    );
  };

  const options = { signal, passive: true };
  pane.addEventListener("scrollend", check, options);
  pane.addEventListener(
    "wheel",
    (e) => {
      wheel = performance.now();
      input(!e.ctrlKey && e.deltaY < 0);
    },
    options,
  );
  pane.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button === 0) pointers.add(e.pointerId);
      input(false);
    },
    options,
  );
  const release = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    check();
  };
  window.addEventListener("pointerup", release, options);
  window.addEventListener("pointercancel", release, options);
  const clearPointers = () => {
    pointers.clear();
    check();
  };
  for (const event of ["blur", "contextmenu", "dragstart"]) {
    window.addEventListener(event, clearPointers, options);
  }
  window.addEventListener(
    "pointermove",
    (e) => {
      if (!e.buttons) clearPointers();
    },
    options,
  );
  const touch = (e: TouchEvent) => {
    touches = e.touches?.length ?? 0;
    if (touches || e.type === "touchmove") input(false);
    else check();
  };
  for (const event of [
    "touchstart",
    "touchmove",
    "touchend",
    "touchcancel",
  ] as const) {
    pane.addEventListener(event, touch, options);
  }

  signal.addEventListener(
    "abort",
    () => {
      window.clearTimeout(timer);
      timer = 0;
      cancelAnimationFrame(raf);
      raf = 0;
      pending = false;
      pointers.clear();
    },
    { once: true },
  );

  return (intent: number) => {
    generation = intent;
    offset = performance.now();
    pending = true;
    check();
  };
}

type SelectionSpan = {
  anchorId: string;
  startId: string;
  endId: string;
};

/**
 * Collects browser-owned offscreen interaction holds as display-unit indices
 * strictly within `[0, layout.count)`:
 * - Native DOM focus inside `list`
 * - Uncapped grow-only text selection while a non-collapsed selection is
 *   anchored inside a mounted `[data-owner]` child of `list` (never triggering
 *   an instant full-thread mount on pane-edge overshoot or `Cmd+A`, and
 *   ignoring collapsed selections or editable inputs)
 */
export function createBrowserHoldCollector(
  pane: HTMLElement,
  list: HTMLElement,
  onChange: () => void,
  signal: AbortSignal,
): (layout: ThreadGeometry) => Set<number> {
  const doc = pane.ownerDocument;
  let selectionSpan: SelectionSpan | undefined;

  const activeAnchorOwner = (): {
    selection: Selection;
    anchorId: string;
  } | null => {
    const selection = doc.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return null;
    }
    if (isEditable(selection.anchorNode)) {
      return null;
    }
    const anchorOwner = ownerElement(selection.anchorNode);
    const anchorId = anchorOwner?.dataset.owner;
    if (!anchorOwner || !anchorId || !list.contains(anchorOwner)) {
      return null;
    }
    return { selection, anchorId };
  };

  doc.addEventListener(
    "selectionchange",
    () => {
      const active = activeAnchorOwner();
      if (!active) {
        if (!selectionSpan) return;
        selectionSpan = undefined;
      }
      onChange();
    },
    { signal },
  );
  list.addEventListener("focusin", onChange, { signal });
  list.addEventListener(
    "focusout",
    () => {
      queueMicrotask(() => {
        if (!signal.aborted) onChange();
      });
    },
    { signal },
  );
  signal.addEventListener(
    "abort",
    () => {
      selectionSpan = undefined;
    },
    { once: true },
  );

  return (layout: ThreadGeometry) => {
    const holds = new Set<number>();
    const count = layout.count;
    if (count === 0) {
      selectionSpan = undefined;
      return holds;
    }

    // 1. Native DOM focus hold.
    const focusedOwner = ownerElement(doc.activeElement);
    const focusedId = focusedOwner?.dataset.owner;
    if (focusedOwner && focusedId && list.contains(focusedOwner)) {
      const idx = layout.indexOf(focusedId);
      if (idx !== undefined && idx >= 0 && idx < count) holds.add(idx);
    }

    // 2. Uncapped grow-only text selection hold (anchored inside `list`).
    const active = activeAnchorOwner();
    if (!active) {
      selectionSpan = undefined;
      return holds;
    }

    const { selection, anchorId } = active;
    let curMin: number | undefined;
    let curMax: number | undefined;
    for (let r = 0; r < selection.rangeCount; r++) {
      const range = selection.getRangeAt(r);
      for (const child of list.children) {
        if (!(child instanceof HTMLElement)) continue;
        const ownerId = child.dataset.owner;
        if (ownerId === undefined) continue;
        if (!range.intersectsNode(child)) continue;
        const idx = layout.indexOf(ownerId);
        if (idx === undefined || idx < 0 || idx >= count) continue;
        curMin = curMin === undefined ? idx : Math.min(curMin, idx);
        curMax = curMax === undefined ? idx : Math.max(curMax, idx);
      }
    }

    // Only grow an existing span while anchored on the same unit.
    const sameAnchor = selectionSpan?.anchorId === anchorId;
    const prevStart = sameAnchor
      ? layout.indexOf(selectionSpan?.startId ?? "")
      : undefined;
    const prevEnd = sameAnchor
      ? layout.indexOf(selectionSpan?.endId ?? "")
      : undefined;

    const minIndex =
      prevStart !== undefined && curMin !== undefined
        ? Math.min(prevStart, curMin)
        : (curMin ?? prevStart);
    const maxIndex =
      prevEnd !== undefined && curMax !== undefined
        ? Math.max(prevEnd, curMax)
        : (curMax ?? prevEnd);

    if (
      minIndex !== undefined &&
      maxIndex !== undefined &&
      minIndex >= 0 &&
      maxIndex < count &&
      minIndex <= maxIndex
    ) {
      const startId = layout.key(minIndex);
      const endId = layout.key(maxIndex);
      if (startId !== undefined && endId !== undefined) {
        selectionSpan = { anchorId, startId, endId };
      }
      for (let i = minIndex; i <= maxIndex; i++) holds.add(i);
    } else {
      selectionSpan = undefined;
    }

    return holds;
  };
}

/**
 * Exact zero-false-positive DOM predicate for pausing follow-at-bottom while a
 * row menu, reaction picker, right-click context menu, or modal dialog is open
 * over the thread. Never matches Tooltips, PreviewCards, Collapsibles, or ReplyBranch.
 */
export function isThreadFollowPaused(
  pane: HTMLElement,
  rowsContainer: HTMLElement,
): boolean {
  if (behindModal(pane)) return true;
  if (rowsContainer.querySelector('[aria-haspopup][aria-expanded="true"]')) {
    return true;
  }
  if (rowsContainer.hasAttribute("data-popup-open")) return true;
  if (
    pane.ownerDocument.querySelector('[role="menu"][data-open]') &&
    rowsContainer.querySelector("[data-popup-open]")
  ) {
    return true;
  }
  return false;
}

/**
 * Observes `document.body` overlay mutations and invokes `onChange` only when
 * `isThreadFollowPaused(pane, rowsContainer)` transitions between true/false.
 */
export function watchThreadFollowPause(
  pane: HTMLElement,
  rowsContainer: HTMLElement,
  onChange: (paused: boolean) => void,
  signal: AbortSignal,
): () => boolean {
  let paused = isThreadFollowPaused(pane, rowsContainer);
  const check = () => {
    if (signal.aborted) return paused;
    const next = isThreadFollowPaused(pane, rowsContainer);
    if (next !== paused) {
      paused = next;
      onChange(next);
    }
    return paused;
  };

  const body = pane.ownerDocument.body;
  if (typeof MutationObserver !== "undefined" && body) {
    const observer = new MutationObserver(() => {
      check();
    });
    observer.observe(body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: FOLLOW_PAUSE_ATTRIBUTES,
    });
    signal.addEventListener("abort", () => observer.disconnect(), {
      once: true,
    });
  }

  return () => {
    paused = isThreadFollowPaused(pane, rowsContainer);
    return paused;
  };
}
