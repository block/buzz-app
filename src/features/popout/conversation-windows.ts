import { invoke, isTauri } from "@tauri-apps/api/core";

/** Conversations shown in their own windows. The main page opens a blank
 * window and renders into it, so a window is another view of this app: its
 * relay, identity, plugins and agents stay here. A window ends with this page. */
export type ConversationTarget = Readonly<{
  channelId: string;
  threadId?: string;
}>;
export type WindowTarget = ConversationTarget;
export type ConversationWindow = Readonly<{
  key: string;
  target: WindowTarget;
  label: string;
  view: Window;
  /** The element the conversation renders into. */
  root: HTMLElement;
}>;

const WINDOW_ATTRIBUTE = "data-buzz-window";

type Listener = () => void;
const listeners = new Set<Listener>();
let windows: readonly ConversationWindow[] = [];

const keyOf = (target: WindowTarget) =>
  `${target.channelId}:${target.threadId ?? ""}`;

function publish(next: readonly ConversationWindow[]) {
  windows = next;
  for (const listener of listeners) listener();
}

export const conversationWindows = {
  snapshot: () => windows,
  /** The open window for `key`, if any. */
  find: (key: string) =>
    windows.find((entry) => entry.key === key && !entry.view.closed),
  subscribe(listener: Listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  /** Closes the window for `key`, if it's open. */
  close(key: string) {
    const entry = windows.find((candidate) => candidate.key === key);
    if (entry) closeView(entry.view, entry.label);
  },
};

// Tauri's macOS web view ignores `close()` on a window it opened, so the
// native side closes it by the title the window was given.
function closeView(view: Window, label: string) {
  view.close();
  if (isTauri())
    invoke("popout_window_close", { title: label }).catch(() => {});
  publish(windows.filter((entry) => entry.view !== view));
}

/** Copies the page's styles and root attributes, and keeps them in step, so
 * the window matches the theme, density and text size the main window shows. */
function mirror(source: Document, view: Window) {
  const target = view.document;
  const copies = new Map<Node, Node>();
  const styled = (node: Node): node is HTMLStyleElement | HTMLLinkElement =>
    node instanceof HTMLStyleElement ||
    (node instanceof HTMLLinkElement && node.rel === "stylesheet");
  // Chromium leaves a linked stylesheet in a blank window unloaded, so a
  // link's already-parsed rules are copied in as inline CSS instead.
  const inline = (link: HTMLLinkElement) => {
    const copy = target.createElement("style");
    const fill = () => {
      try {
        copy.textContent = [...(link.sheet?.cssRules ?? [])]
          .map((rule) => rule.cssText)
          .join("\n");
      } catch {
        copy.textContent = `@import url(${JSON.stringify(link.href)});`;
      }
    };
    if (link.sheet) fill();
    else link.addEventListener("load", fill, { once: true });
    return copy;
  };
  const add = (node: Node) => {
    if (!styled(node) || copies.has(node)) return;
    const copy =
      node instanceof HTMLLinkElement
        ? inline(node)
        : (node.cloneNode(true) as HTMLElement);
    target.head.append(copy);
    copies.set(node, copy);
  };
  // Relative URLs in the copied CSS (fonts, images) resolve against the app.
  const base = target.createElement("base");
  base.href = source.baseURI;
  target.head.prepend(base);
  const attributes = (from: Element, to: Element) => {
    for (const { name } of [...to.attributes])
      if (!from.hasAttribute(name) && name !== WINDOW_ATTRIBUTE)
        to.removeAttribute(name);
    for (const { name, value } of [...from.attributes])
      to.setAttribute(name, value);
  };
  for (const node of source.head.childNodes) add(node);
  attributes(source.documentElement, target.documentElement);
  attributes(source.body, target.body);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") {
        if (record.target === source.documentElement)
          attributes(source.documentElement, target.documentElement);
        else if (record.target === source.body)
          attributes(source.body, target.body);
        continue;
      }
      for (const node of record.addedNodes) add(node);
      for (const node of record.removedNodes) {
        (copies.get(node) as ChildNode | undefined)?.remove();
        copies.delete(node);
      }
      // A style rewritten in place: its text edited, or replaced through
      // `textContent`, as development reloads and plugins do.
      const style = copies.has(record.target)
        ? record.target
        : record.target.parentNode;
      const copy = style && copies.get(style);
      if (style && copy) copy.textContent = style.textContent;
    }
  });
  observer.observe(source.head, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  observer.observe(source.documentElement, { attributes: true });
  observer.observe(source.body, { attributes: true });
  return () => observer.disconnect();
}

/**
 * Opens `target` in its own window, or brings its open window forward.
 * Call it from the click that asks for it, with that click's window: a window
 * opens only on a gesture, and a gesture counts only in its own window.
 * Returns false when the window couldn't open.
 */
export function openConversationWindow(
  target: WindowTarget,
  label: string,
  /** The window the click was in: only it holds the gesture. */
  from: Window = window,
): boolean {
  const key = keyOf(target);
  const open = windows.find((entry) => entry.key === key);
  if (open && !open.view.closed) {
    open.view.focus();
    return true;
  }
  const size = "width=560,height=760";
  // WebKit hands Tauri an empty URL for open(""), which Tauri can't parse
  // and so denies; about:blank is the one URL the native side admits.
  const view = from.open("about:blank", "", size);
  if (!view) return false;
  view.document.title = label;
  // Lets plugin and theme CSS tell the window apart: `[data-buzz-window="conversation"]`.
  view.document.documentElement.setAttribute(WINDOW_ATTRIBUTE, "conversation");
  const root = view.document.createElement("div");
  root.dataset.conversationWindow = "";
  root.style.cssText =
    "position:fixed;inset:0;display:flex;flex-direction:column;min-height:0;background:var(--surface-panel)";
  view.document.body.append(root);
  const stopMirror = mirror(document, view);
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    stopMirror();
    clearInterval(watch);
    window.removeEventListener("pagehide", closeWithPage);
    publish(windows.filter((entry) => entry.view !== view));
  };
  const closeWithPage = () => {
    end();
    closeView(view, label);
  };
  // Closing a native window doesn't always run the page's unload handlers.
  const watch = setInterval(() => view.closed && end(), 1000);
  view.addEventListener("pagehide", end);
  window.addEventListener("pagehide", closeWithPage);
  publish([
    ...windows.filter((entry) => entry.key !== key),
    { key, target, label, view, root },
  ]);
  return true;
}
