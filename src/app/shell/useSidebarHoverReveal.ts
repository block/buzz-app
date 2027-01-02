import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  activeModal,
  behindActiveOverlay,
  hasOpenMenu,
  hasOpenSuggestion,
  observeOverlays,
} from "../../shared/design-system/overlayLayer";
import { hoverOpenTiming } from "../../shared/design-system/ui/hoverIntent";

/** Matches `--time-settle` (220ms) with a small margin so moving right into the
 * sidebar while it animates open does not prematurely close it. */
const OPEN_GLIDE_GRACE_MS = 260;

/** Brief cooldown after pressing Escape so resting on the left edge does not
 * immediately reopen the sidebar. */
const ESCAPE_COOLDOWN_MS = 350;

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""]';

const UNAVAILABLE_OVERLAY =
  '[hidden], [inert], [aria-hidden="true"], [data-closed], [data-ending-style]';

const POPUP_ROLE_SELECTOR = '[role="dialog"], [role="menu"], [role="listbox"]';

function isNonSheetOverlay(popup: Element): boolean {
  return (
    !popup.hasAttribute("data-details-sheet-surface") &&
    !popup.closest("[data-details-sheet]")
  );
}

function hasOpenOwnedPopover(container: HTMLElement | null): boolean {
  if (!container) return false;
  const triggers = container.querySelectorAll(
    '[aria-haspopup][aria-expanded="true"][aria-controls]',
  );
  for (const trigger of triggers) {
    const ids = trigger.getAttribute("aria-controls")?.split(/\s+/) ?? [];
    for (const id of ids) {
      if (!id) continue;
      const popup = document.getElementById(id);
      if (!popup?.matches(POPUP_ROLE_SELECTOR)) continue;
      if (!isNonSheetOverlay(popup)) continue;
      if (popup.closest(UNAVAILABLE_OVERLAY)) continue;
      return true;
    }
  }
  return false;
}

function hasEditableFocusInside(container: HTMLElement | null): boolean {
  if (!container) return false;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  if (!container.contains(active)) return false;
  return active.matches(EDITABLE_SELECTOR) || active.isContentEditable;
}

/**
 * Temporarily reveals the collapsed desktop sidebar when the pointer rests on
 * the left edge of the workspace, using the shell's native open/close state.
 * Only attaches window listeners while the sidebar is hover-revealed.
 */
export function useSidebarHoverReveal({
  enabled,
  sidebarOpen,
  settingsOpen,
  creationOpen,
  navigationRef,
}: {
  enabled: boolean;
  sidebarOpen: boolean;
  settingsOpen: boolean;
  creationOpen: boolean;
  navigationRef: RefObject<HTMLDivElement | null>;
}) {
  const [hoverOpen, setHoverOpen] = useState(false);
  const openTimerRef = useRef<number | undefined>(undefined);
  const closeTimerRef = useRef<number | undefined>(undefined);
  const openedAtRef = useRef(0);
  const escapeCooldownUntilRef = useRef(0);
  const pointerDownInsideRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const creationOpenRef = useRef(creationOpen);
  creationOpenRef.current = creationOpen;

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current !== undefined) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = undefined;
    }
  }, []);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== undefined) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
  }, []);

  const clearHoverOpen = useCallback(() => {
    clearOpenTimer();
    clearCloseTimer();
    pointerDownInsideRef.current = false;
    setHoverOpen(false);
  }, [clearOpenTimer, clearCloseTimer]);

  const isHeldOpen = useCallback(() => {
    if (creationOpenRef.current) return true;
    if (pointerDownInsideRef.current) return true;
    if (hasOpenMenu(document)) return true;
    if (hasOpenOwnedPopover(navigationRef.current)) return true;
    if (hasEditableFocusInside(navigationRef.current)) return true;
    return false;
  }, [navigationRef]);

  const isBlockedForOpen = useCallback(() => {
    if (!enabled || sidebarOpen || settingsOpen) return true;
    if (Date.now() < escapeCooldownUntilRef.current) return true;
    if (document.documentElement.dataset.sidebarResizing === "dragging")
      return true;
    if (activeModal(document)) return true;
    return false;
  }, [enabled, sidebarOpen, settingsOpen]);

  const isPointInsideSidebar = useCallback(
    (x: number, y: number) => {
      const nav = navigationRef.current;
      if (!nav) return false;
      const rect = nav.getBoundingClientRect();
      let rightEdge = rect.right;
      if (Date.now() - openedAtRef.current < OPEN_GLIDE_GRACE_MS) {
        const content = nav.firstElementChild;
        if (content instanceof HTMLElement) {
          const contentWidth = Math.max(
            content.getBoundingClientRect().width,
            content.scrollWidth,
            content.offsetWidth,
          );
          rightEdge = Math.max(rightEdge, rect.left + contentWidth);
        }
      }
      const workspace = nav.closest(".shell-workspace");
      const workspaceRect = workspace?.getBoundingClientRect();
      const verticalTop =
        workspaceRect && workspaceRect.height > 0
          ? workspaceRect.top
          : rect.top;
      const verticalBottom =
        workspaceRect && workspaceRect.height > 0
          ? workspaceRect.bottom
          : rect.bottom;
      return (
        x >= 0 && x <= rightEdge && y >= verticalTop && y <= verticalBottom
      );
    },
    [navigationRef],
  );

  const closeNow = useCallback(() => {
    clearOpenTimer();
    clearCloseTimer();
    pointerDownInsideRef.current = false;
    const nav = navigationRef.current;
    const active = document.activeElement;
    if (
      nav &&
      active instanceof HTMLElement &&
      nav.contains(active) &&
      !hasEditableFocusInside(nav)
    ) {
      active.blur();
    }
    setHoverOpen(false);
  }, [clearOpenTimer, clearCloseTimer, navigationRef]);

  const scheduleClose = useCallback(() => {
    if (closeTimerRef.current !== undefined) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = undefined;
      if (isHeldOpen()) return;
      const pointer = lastPointerRef.current;
      if (pointer && isPointInsideSidebar(pointer.x, pointer.y)) return;
      closeNow();
    }, hoverOpenTiming.control.closeDelay);
  }, [closeNow, isHeldOpen, isPointInsideSidebar]);

  const scheduleOpen = useCallback(() => {
    clearOpenTimer();
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = undefined;
      if (isBlockedForOpen()) return;
      openedAtRef.current = Date.now();
      clearCloseTimer();
      setHoverOpen(true);
    }, hoverOpenTiming.control.delay);
  }, [clearCloseTimer, clearOpenTimer, isBlockedForOpen]);

  // Reset hover state whenever the feature is disabled, pinned open, or Settings opens.
  useEffect(() => {
    if (!enabled || sidebarOpen || settingsOpen) {
      clearHoverOpen();
    }
  }, [enabled, sidebarOpen, settingsOpen, clearHoverOpen]);

  // Clear pending timers on unmount.
  useEffect(
    () => () => {
      clearOpenTimer();
      clearCloseTimer();
    },
    [clearOpenTimer, clearCloseTimer],
  );

  // Re-evaluate closing when the sidebar's New menu closes.
  useEffect(() => {
    if (!hoverOpen || creationOpen) return;
    if (isHeldOpen()) return;
    const pointer = lastPointerRef.current;
    if (!pointer || !isPointInsideSidebar(pointer.x, pointer.y)) {
      scheduleClose();
    }
  }, [
    hoverOpen,
    creationOpen,
    isHeldOpen,
    isPointInsideSidebar,
    scheduleClose,
  ]);

  // Attach dismissal listeners only while hover-revealed.
  useEffect(() => {
    if (!hoverOpen) return;
    const nav = navigationRef.current;

    const evaluateClose = () => {
      if (activeModal(document)) {
        closeNow();
        return;
      }
      if (isHeldOpen()) {
        clearCloseTimer();
        return;
      }
      const pointer = lastPointerRef.current;
      if (pointer && isPointInsideSidebar(pointer.x, pointer.y)) {
        clearCloseTimer();
        return;
      }
      scheduleClose();
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.buttons === 0) pointerDownInsideRef.current = false;
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      if (isHeldOpen()) {
        clearCloseTimer();
        return;
      }
      if (isPointInsideSidebar(event.clientX, event.clientY)) {
        clearCloseTimer();
      } else {
        scheduleClose();
      }
    };

    const onNavPointerDown = () => {
      pointerDownInsideRef.current = true;
      clearCloseTimer();
    };

    const onPointerUp = () => {
      if (!pointerDownInsideRef.current) return;
      pointerDownInsideRef.current = false;
      evaluateClose();
    };

    const onNavPointerLeave = (event: PointerEvent) => {
      if (event.clientX <= 0 || event.relatedTarget === null) {
        lastPointerRef.current = null;
        if (!isHeldOpen()) scheduleClose();
      }
    };

    const onDocumentMouseLeave = () => {
      lastPointerRef.current = null;
      if (!isHeldOpen()) scheduleClose();
    };

    const onWindowBlur = () => {
      lastPointerRef.current = null;
      pointerDownInsideRef.current = false;
      if (!isHeldOpen()) scheduleClose();
    };

    const onNavFocusOut = () => {
      queueMicrotask(evaluateClose);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.shiftKey &&
        !event.defaultPrevented &&
        !event.isComposing &&
        event.keyCode !== 229 &&
        !activeModal(document) &&
        !hasOpenMenu(document) &&
        !hasOpenSuggestion(document) &&
        !hasOpenOwnedPopover(nav) &&
        !(nav && behindActiveOverlay(nav, null, isNonSheetOverlay)) &&
        !creationOpenRef.current
      ) {
        event.preventDefault();
        escapeCooldownUntilRef.current = Date.now() + ESCAPE_COOLDOWN_MS;
        closeNow();
      }
    };

    const stopOverlays = observeOverlays(evaluateClose, document.body);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("blur", onWindowBlur);
    // Register on document (bubbling) so Escape closes the hover-revealed
    // sidebar before window-level global shortcuts (e.g. mark-read) run, while
    // yielding to modals, menus, suggestions, and popovers above it.
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mouseleave", onDocumentMouseLeave);
    nav?.addEventListener("pointerdown", onNavPointerDown);
    nav?.addEventListener("pointerleave", onNavPointerLeave);
    nav?.addEventListener("focusout", onNavFocusOut);

    return () => {
      stopOverlays();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mouseleave", onDocumentMouseLeave);
      nav?.removeEventListener("pointerdown", onNavPointerDown);
      nav?.removeEventListener("pointerleave", onNavPointerLeave);
      nav?.removeEventListener("focusout", onNavFocusOut);
    };
  }, [
    hoverOpen,
    navigationRef,
    clearCloseTimer,
    closeNow,
    isHeldOpen,
    isPointInsideSidebar,
    scheduleClose,
  ]);

  const onTriggerPointerEnter = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "touch" || event.buttons !== 0) return;
      if (isBlockedForOpen()) return;
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      scheduleOpen();
    },
    [isBlockedForOpen, scheduleOpen],
  );

  const onTriggerPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "touch" || event.buttons !== 0) return;
      if (isBlockedForOpen()) {
        clearOpenTimer();
        return;
      }
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      scheduleOpen();
    },
    [clearOpenTimer, isBlockedForOpen, scheduleOpen],
  );

  const onTriggerPointerLeave = useCallback(() => {
    clearOpenTimer();
  }, [clearOpenTimer]);

  return {
    hoverOpen,
    clearHoverOpen,
    showTrigger: enabled && !sidebarOpen && !hoverOpen && !settingsOpen,
    triggerProps: {
      onPointerEnter: onTriggerPointerEnter,
      onPointerMove: onTriggerPointerMove,
      onPointerLeave: onTriggerPointerLeave,
    },
  };
}
