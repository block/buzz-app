// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { stubAvatarBrowserApis } from "./avatar-testing";
stubAvatarBrowserApis();
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RelaySession } from "../relay/session";
import { AgentAvatar } from "./AgentAvatar";

vi.mock("../../shared/design-system/ui/agent-thinking/ThinkingBadge", () => ({
  ThinkingBadge: ({
    thinking,
    avatarSize,
  }: {
    thinking: boolean;
    avatarSize: number;
  }) => (
    <span data-avatar-size={avatarSize}>
      {thinking ? "Thinking motion" : "Available motion"}
    </span>
  ),
}));
afterEach(() => {
  cleanup();
});

it("follows only this agent's fresh working activity and returns when the turn ends", () => {
  let turns: { agent: string; channelId: string; state: string }[] = [];
  let typing: { agent: string; channelId: string }[] = [];
  const listeners = new Set<() => void>();
  const activity = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => ({ turns, typing }),
  };
  const session = { agentActivity: activity } as unknown as RelaySession;
  const { unmount } = render(
    <AgentAvatar
      session={session}
      agentPubkey="agent"
      channelId="channel"
      alt="Agent"
      fallback="A"
      shape="squircle"
      statusBadge="online"
    />,
  );
  expect(screen.getByText("Available motion")).toBeInTheDocument();
  const update = (next: typeof turns) =>
    act(() => {
      turns = next;
      for (const listener of listeners) listener();
    });
  update([{ agent: "other", channelId: "channel", state: "working" }]);
  expect(screen.getByText("Available motion")).toBeInTheDocument();
  update([{ agent: "agent", channelId: "elsewhere", state: "working" }]);
  expect(screen.getByText("Available motion")).toBeInTheDocument();
  update([{ agent: "agent", channelId: "channel", state: "working" }]);
  expect(screen.getByText("Thinking motion")).toBeInTheDocument();
  update([{ agent: "agent", channelId: "channel", state: "ended" }]);
  expect(screen.getByText("Available motion")).toBeInTheDocument();
  typing = [{ agent: "agent", channelId: "channel" }];
  update([]);
  expect(screen.getByText("Thinking motion")).toBeInTheDocument();
  typing = [];
  update([]);
  expect(screen.getByText("Available motion")).toBeInTheDocument();
  unmount();
  expect(listeners.size).toBe(0);
});

it("draws a badge that appears after mount at the avatar's reported width, never at a hidden box's", () => {
  const observed = new Map<Element, ResizeObserverCallback>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        observed.set(target, this.callback);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 30, 30),
  );
  const report = (target: Element, inlineSize: number) =>
    act(() =>
      observed.get(target)?.(
        [
          {
            target,
            borderBoxSize: [{ inlineSize, blockSize: inlineSize }],
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      ),
    );
  const avatars = (count: number, working: boolean) => (
    <div>
      {["Agent 0", "Agent 1"].slice(0, count).map((name) => (
        <AgentAvatar
          key={name}
          alt={name}
          fallback="A"
          shape="squircle"
          size="small"
          working={working}
        />
      ))}
    </div>
  );
  const sizes = () =>
    Array.from(document.querySelectorAll("[data-avatar-size]"), (node) =>
      node.getAttribute("data-avatar-size"),
    );
  const { rerender } = render(avatars(1, false));
  const first = screen.getByRole("img", { name: "Agent 0" });
  report(first, 30);
  rerender(avatars(1, true));
  expect(sizes()).toEqual(["30"]);
  // A hidden avatar reports an empty box; the next one does not take it.
  report(first, 0);
  rerender(avatars(2, true));
  expect(sizes()[1]).toBe("30");
  vi.restoreAllMocks();
});
