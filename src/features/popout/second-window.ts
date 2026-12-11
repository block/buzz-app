import { invoke, isTauri } from "@tauri-apps/api/core";

declare global {
  interface Window {
    __BUZZ_WINDOW_ROLE__?: string;
  }
}

const roleKey = "buzz.window-role";

function readRole() {
  if (typeof window === "undefined") return false;
  const asked =
    window.__BUZZ_WINDOW_ROLE__ === "secondary" ||
    new URLSearchParams(window.location.search).get("window") === "secondary";
  try {
    // Navigation rewrites the address, so a reload must still know its role.
    if (asked) sessionStorage.setItem(roleKey, "secondary");
    return asked || sessionStorage.getItem(roleKey) === "secondary";
  } catch {
    return asked;
  }
}

/** This page is the side window: a second copy of Buzz that shows the
 * sections moved out of main and leaves notifications, local agents and host
 * processes to main. */
export const secondaryWindow = readRole();

// Lets plugin and theme CSS tell the window apart: `[data-buzz-window="side"]`.
if (secondaryWindow && typeof document !== "undefined")
  document.documentElement.setAttribute("data-buzz-window", "side");

type Message =
  | { type: "ping" }
  | { type: "open"; scope?: string | undefined }
  | { type: "closed" }
  | { type: "close" }
  | { type: "focus" }
  /** The side window has loaded and asks whether it may come forward. */
  | { type: "ready" }
  /** Main's answer: the person clicked or typed in main since Pop out. */
  | { type: "settle"; busy: boolean }
  /** The side window hands a main-only screen to main. */
  | { type: "open-in-main"; target: unknown };

const channelName = "buzz.side-window";
type Listener = () => void;
const listeners = new Set<Listener>();
let open = secondaryWindow;
/** The community the side window's sidebar shows, as its sidebar scope. */
let shown: string | undefined;
let channel: BroadcastChannel | undefined;
/** In main: when Pop out was asked, and whether input in main followed. */
let opening: { busy: boolean } | undefined;
let mainOpener: ((target: unknown) => void) | undefined;

function setOpen(next: boolean, scope = next ? shown : undefined) {
  if (open === next && shown === scope) return;
  open = next;
  shown = scope;
  for (const listener of listeners) listener();
}

function post(message: Message) {
  channel?.postMessage(message);
}

function closeSelf() {
  post({ type: "closed" });
  if (isTauri())
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().close())
      .catch(() => window.close());
  else window.close();
}

function focusSelf() {
  if (isTauri())
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().setFocus())
      .catch(() => {});
  else window.focus();
}

if (typeof BroadcastChannel !== "undefined" && typeof window !== "undefined") {
  channel = new BroadcastChannel(channelName);
  channel.onmessage = (event: MessageEvent<Message>) => {
    const message = event.data;
    if (secondaryWindow) {
      if (message.type === "ping") post({ type: "open", scope: shown });
      else if (message.type === "close") closeSelf();
      else if (message.type === "focus") focusSelf();
      else if (message.type === "settle" && !message.busy) focusSelf();
      return;
    }
    if (message.type === "open-in-main") {
      mainOpener?.(message.target);
      focusSelf();
    } else if (message.type === "ready") {
      // Only a Pop out may bring it forward, not a reload of the side window.
      post({ type: "settle", busy: opening ? opening.busy : true });
      opening = undefined;
    } else if (message.type === "open") setOpen(true, message.scope);
    else if (message.type === "closed") setOpen(false);
  };
  if (secondaryWindow) {
    // Main reacts to the window opening (its sidebar changes) and can take
    // focus back; once that settles, come forward unless the person has
    // since clicked or typed in main.
    const ready = () => setTimeout(() => post({ type: "ready" }), 400);
    // Module scripts can run after the page has already loaded.
    if (document.readyState === "complete") ready();
    else window.addEventListener("load", ready, { once: true });
    post({ type: "open" });
    window.addEventListener("pagehide", () => post({ type: "closed" }));
  } else {
    post({ type: "ping" });
    const busy = () => {
      if (opening) opening.busy = true;
    };
    window.addEventListener("pointerdown", busy, true);
    window.addEventListener("keydown", busy, true);
  }
}

// The native window can close without its page saying so.
if (!secondaryWindow)
  void Promise.resolve()
    .then(() => (isTauri() ? import("@tauri-apps/api/event") : undefined))
    .then((event) => event?.listen("side-window-closed", () => setOpen(false)))
    .catch(() => {});

/** The side window as either page sees it. In the side window it is always
 * open, and closing it closes that page. */
export const sideWindow = {
  isOpen: () => open,
  /** In main: how a screen handed over from the side window opens. */
  setMainOpener(opener: (target: unknown) => void) {
    mainOpener = opener;
    return () => {
      if (mainOpener === opener) mainOpener = undefined;
    };
  },
  /** In the side window: opens `target` in main and brings main forward. */
  openInMain(target: unknown) {
    post({ type: "open-in-main", target });
  },
  /** The side window is open on this community, so it shows its moved sections. */
  shows: (scope: string) => open && shown === scope,
  /** The side window reports the community its sidebar shows. */
  showing(scope: string) {
    if (!secondaryWindow || shown === scope) return;
    shown = scope;
    post({ type: "open", scope });
    for (const listener of listeners) listener();
  },
  subscribe(listener: Listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  /** Opens the side window, or brings it forward. Call it in a click. */
  open(): boolean {
    if (secondaryWindow) {
      focusSelf();
      return true;
    }
    if (!open) opening = { busy: false };
    if (isTauri()) {
      void invoke("side_window_open").catch((error) =>
        console.error("Couldn't open the side window", error),
      );
      return true;
    }
    const url = new URL(window.location.href);
    url.search = "?window=secondary";
    url.hash = "";
    return !!window.open(url.href, "buzz-side-window", "width=1000,height=800");
  },
  close() {
    if (secondaryWindow) closeSelf();
    else {
      post({ type: "close" });
      if (isTauri()) void invoke("side_window_close").catch(() => {});
      setOpen(false);
    }
  },
  focus() {
    if (secondaryWindow) focusSelf();
    else if (isTauri()) void invoke("side_window_open").catch(() => {});
    else post({ type: "focus" });
  },
};
