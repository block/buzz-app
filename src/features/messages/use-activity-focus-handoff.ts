import { useLayoutEffect, type RefObject } from "react";

/**
 * Preserve keyboard position when an activity owner retires or is replaced.
 * Focus moves to the nearest activity bubble, such as a queued request's,
 * before any other button: agent avatars and names beside a bubble are
 * profile buttons, and they often sit nearer. Controls marked
 * `data-focus-handoff-skip` (an inline Stop that shows only on hover or
 * keyboard focus) never take focus, so Enter or Space can't act on a hidden
 * control.
 */
export function useActivityFocusHandoff(owner: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const node = owner.current;
    return () => {
      const scope = node?.closest<HTMLElement>("[data-message-scroller]");
      const focused = node?.ownerDocument.activeElement;
      if (!node || !scope || !focused || !node.contains(focused)) return;
      const top = node.getBoundingClientRect().top;
      queueMicrotask(() => {
        if (
          !scope.isConnected ||
          scope.ownerDocument.activeElement !== scope.ownerDocument.body
        )
          return;
        const buttons = [
          ...scope.querySelectorAll<HTMLButtonElement>(
            "[data-message-id] button:not([disabled])",
          ),
        ];
        const nearest = buttons
          .filter(
            (button) =>
              button.getClientRects().length &&
              !button.closest(
                "[inert], [aria-hidden='true'], [data-focus-handoff-skip]",
              ),
          )
          .sort(
            (a, b) =>
              Math.abs(a.getBoundingClientRect().top - top) -
              Math.abs(b.getBoundingClientRect().top - top),
          );
        const target =
          nearest.find((button) => button.matches("[data-activity-summary]")) ??
          nearest[0];
        (target ?? scope).focus({ preventScroll: true });
      });
    };
  }, [owner]);
}
