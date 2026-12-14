import { focusWithKeyboard } from "../shared/design-system/useKeyboardFocusVisibility";
import { behindActiveOverlay } from "../shared/design-system/overlayLayer";
import { inEditable } from "../features/shortcuts/bindings";

const PRIMARY = "[data-main-workspace], [data-solo-focus-pane]";
const WORKSPACE = `${PRIMARY}, [data-panel-workspace]`;
const COVERING = `${WORKSPACE}, [data-panel-dock]`;

function available(element: HTMLElement) {
  if (
    element.closest('[hidden], [inert], [aria-hidden="true"]') ||
    !element.getClientRects().length
  )
    return false;
  const bounds = element.getBoundingClientRect();
  const front = document
    .elementsFromPoint(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    )
    .find((hit) => hit.closest(COVERING))
    ?.closest(COVERING);
  // Skip notifications, but include dock content without its own workspace.
  return front === element.closest(COVERING);
}

function workspaces() {
  return Array.from(
    document
      .getElementById("main-content")
      ?.querySelectorAll<HTMLElement>(WORKSPACE) ?? [],
  );
}

function focusedWorkspace() {
  return document.activeElement?.closest<HTMLElement>(WORKSPACE);
}

/** A tool tab without a composer must never redirect typing to another pane. */
export function composerFocusTarget() {
  const main = document.getElementById("main-content");
  return composerIn(
    focusedWorkspace() ?? main?.querySelector<HTMLElement>(PRIMARY) ?? main,
  );
}

function composerIn(root: HTMLElement | null | undefined) {
  return Array.from(
    root?.querySelectorAll<HTMLElement>(
      '[data-tab-focus]:is([role="textbox"], input, textarea)',
    ) ?? [],
  ).find(
    (element) =>
      available(element) &&
      !element.matches(
        '[aria-disabled="true"], [disabled], [readonly], [contenteditable="false"]',
      ),
  );
}

/** Runs after shortcuts: native editing delivers the first key to the newly
 * focused editor, preserving its selection, input rules and undo history. */
export function focusComposerOnTyping(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.getModifierState("AltGraph") ||
    event.key.length !== 1 ||
    event.key === " " ||
    inEditable(event) ||
    event
      .composedPath()
      .some((target) =>
        (target as Element).closest?.(
          '.xterm, [role="combobox"], [role="slider"], [role="spinbutton"], [role="grid"], [role="tree"]',
        ),
      )
  )
    return;
  const target = composerFocusTarget();
  if (target?.matches("[data-composer-input]") && !behindActiveOverlay(target))
    focusKeyboardTarget(target);
}

/** Search selects a conversation in main, regardless of its previous focus. */
export function conversationFocusTarget(channelId: string) {
  const conversation = document
    .getElementById("main-content")
    ?.querySelector(`[data-channel-workspace="${CSS.escape(channelId)}"]`);
  const main = conversation?.querySelector<HTMLElement>(PRIMARY);
  return (
    composerIn(main) ??
    [
      ...(main?.querySelectorAll<HTMLElement>("[data-message-scroller]") ?? []),
      ...(main?.querySelectorAll<HTMLElement>("[data-channel-history]") ?? []),
    ].find(available)
  );
}

export function focusKeyboardTarget(target: HTMLElement | undefined) {
  if (!target) return;
  focusWithKeyboard(target);
}

/** Resume typing in a conversation; tool panes fall back to their selected tab. */
export function paneFocusTarget(pane?: "main" | "side") {
  const targets = workspaces()
    .filter(
      (workspace) =>
        !pane ||
        workspace.matches(pane === "main" ? PRIMARY : "[data-panel-workspace]"),
    )
    .map(
      (pane) =>
        composerIn(pane) ??
        pane.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'),
    )
    .filter((target): target is HTMLElement => !!target && available(target));
  if (pane) return targets[0];
  const index = targets.findIndex(
    (target) => target.closest(WORKSPACE) === focusedWorkspace(),
  );
  return targets[(index + 1) % targets.length];
}
