import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { KeyboardShortcut } from "../../shared/design-system/ui/KeyboardShortcut";

const actions = [
  "button",
  "a[href]",
  "summary",
  "input:not([type=hidden])",
  "textarea",
  "select",
  "[contenteditable=true]",
  "[tabindex='0']",
  ...[
    "button",
    "link",
    "tab",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "checkbox",
    "radio",
    "switch",
    "combobox",
    "treeitem",
  ].map((role) => `[role="${role}"]`),
].join(",");

function visiblePoint(target: HTMLElement) {
  if (
    target.matches(":disabled") ||
    target.closest("[inert],[aria-hidden=true],[aria-disabled=true]")
  )
    return;
  const rect = target.getBoundingClientRect();
  const left = Math.max(0, rect.left);
  const right = Math.min(innerWidth, rect.right);
  const top = Math.max(0, rect.top);
  const bottom = Math.min(innerHeight, rect.bottom);
  if (
    right <= left ||
    bottom <= top ||
    target.checkVisibility?.({
      opacityProperty: true,
      visibilityProperty: true,
    }) === false
  )
    return;
  const y = (top + bottom) / 2;
  for (const fraction of [0.9, 0.5, 0.1]) {
    const x = left + (right - left) * fraction;
    if (document.elementFromPoint(x, y)?.closest(actions) === target)
      return { x, y };
  }
}

function collectHints() {
  const targets = Array.from(
    document.querySelectorAll<HTMLElement>(actions),
  ).flatMap((target) => {
    const point = visiblePoint(target);
    return point ? [{ target, ...point }] : [];
  });
  const width = String(targets.length).length;
  return targets.map((item, index) => ({
    ...item,
    key: String(index + 1).padStart(width, "0"),
  }));
}

export function ActionKeyHints() {
  const [shown, setShown] = useState<ReturnType<typeof collectHints>>([]);
  useEffect(() => {
    let timer: number | undefined;
    let hints: ReturnType<typeof collectHints> = [];
    let prefix = "";
    let consumedDigit = "";
    function clear() {
      window.clearTimeout(timer);
      timer = undefined;
      if (hints.length) setShown([]);
      hints = [];
      prefix = "";
    }
    function keydown(event: KeyboardEvent) {
      if (
        event.key === "Control" &&
        !event.repeat &&
        !event.altKey &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.isComposing
      ) {
        clear();
        timer = window.setTimeout(() => {
          hints = collectHints();
          setShown(hints);
        }, 450);
        return;
      }
      if (event.key === "Control" && event.repeat) return;
      if (event.repeat && event.ctrlKey && event.key === consumedDigit) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (
        !hints.length ||
        !event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        !/^\d$/.test(event.key)
      ) {
        clear();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      consumedDigit = event.key;
      prefix += event.key;
      const remaining = hints.filter((item) => item.key.startsWith(prefix));
      const target = remaining.find((item) => item.key === prefix)?.target;
      if (!remaining.length || target) clear();
      else setShown(remaining);
      if (target && visiblePoint(target)) {
        target.focus({ preventScroll: true });
        if (target instanceof HTMLSelectElement && target.showPicker)
          target.showPicker();
        else target.click();
      }
    }
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    window.addEventListener("keydown", keydown, options);
    window.addEventListener(
      "keyup",
      (event) => {
        if (event.key === consumedDigit || event.key === "Control")
          consumedDigit = "";
        if (event.key === "Control") clear();
      },
      options,
    );
    for (const name of ["blur", "resize", "scroll", "pointerdown"])
      window.addEventListener(name, clear, options);
    document.addEventListener("visibilitychange", clear, options);
    return () => {
      listeners.abort();
      clear();
    };
  }, []);
  return createPortal(
    shown.map(({ key, x, y }) => (
      <span
        key={key}
        data-action-key-hint=""
        aria-hidden="true"
        className="pointer-events-none fixed -translate-x-1/2 -translate-y-1/2"
        style={{ left: x, top: y, zIndex: "var(--layer-toast)" }}
      >
        <KeyboardShortcut text={key} label={key} />
      </span>
    )),
    document.body,
  );
}
