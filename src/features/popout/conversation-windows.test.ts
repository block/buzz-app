// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  conversationWindows,
  openConversationWindow,
} from "./conversation-windows";

// An iframe stands in for the native window: a second document in this realm.
function opener() {
  const frames: HTMLIFrameElement[] = [];
  const from = {
    open: vi.fn(() => {
      const frame = document.createElement("iframe");
      document.body.append(frame);
      frames.push(frame);
      return frame.contentWindow;
    }),
  } as unknown as Window;
  return { from, frames };
}

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.head.replaceChildren();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-theme");
});

it("opens a window that carries the page's styles and theme", async () => {
  const style = document.createElement("style");
  style.textContent = ".a { color: red }";
  document.head.append(style);
  document.documentElement.dataset.theme = "dark";
  const { from } = opener();

  expect(openConversationWindow({ channelId: "c1" }, "launch-room", from)).toBe(
    true,
  );
  const [entry] = conversationWindows.snapshot();
  const view = entry?.view.document;
  expect(view?.title).toBe("launch-room");
  expect(view?.head.querySelector("style")?.textContent).toBe(
    ".a { color: red }",
  );
  expect(view?.documentElement.dataset.theme).toBe("dark");
  expect(entry?.root.isConnected).toBe(true);

  // Later changes follow: a theme switch and a style added by a plugin.
  document.documentElement.dataset.theme = "light";
  const added = document.createElement("style");
  added.textContent = ".b {}";
  document.head.append(added);
  await Promise.resolve();
  expect(view?.documentElement.dataset.theme).toBe("light");
  expect(view?.head.querySelectorAll("style")).toHaveLength(2);
  added.textContent = ".b { color: blue }";
  await Promise.resolve();
  expect(view?.head.querySelectorAll("style")[1]?.textContent).toBe(
    ".b { color: blue }",
  );
  added.remove();
  await Promise.resolve();
  expect(view?.head.querySelectorAll("style")).toHaveLength(1);
});

it("brings an open conversation's window forward instead of opening another", () => {
  const { from } = opener();
  openConversationWindow({ channelId: "c1", threadId: "t1" }, "Thread", from);
  const [entry] = conversationWindows.snapshot();
  if (!entry) throw new Error("no window");
  const focus = vi.spyOn(entry.view, "focus");
  openConversationWindow({ channelId: "c1", threadId: "t1" }, "Thread", from);
  expect(from.open).toHaveBeenCalledTimes(1);
  expect(focus).toHaveBeenCalled();
  // A different thread in the same channel gets its own window.
  openConversationWindow({ channelId: "c1" }, "launch-room", from);
  expect(conversationWindows.snapshot()).toHaveLength(2);
});

it("reports a window the click couldn't open, and ends windows with the page", () => {
  const blocked = { open: vi.fn(() => null) } as unknown as Window;
  expect(openConversationWindow({ channelId: "c1" }, "x", blocked)).toBe(false);
  expect(conversationWindows.snapshot()).toHaveLength(0);

  const { from } = opener();
  openConversationWindow({ channelId: "c2" }, "random", from);
  const [opened] = conversationWindows.snapshot();
  if (!opened) throw new Error("no window");
  const close = vi.spyOn(opened.view, "close");
  window.dispatchEvent(new Event("pagehide"));
  expect(close).toHaveBeenCalled();
  expect(conversationWindows.snapshot()).toHaveLength(0);
});
