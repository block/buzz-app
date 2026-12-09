// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { stubAvatarBrowserApis } from "../agents/avatar-testing";
import {
  ActivityIndicatorPresentation,
  useActivityTypingReplacement,
} from "../conversation/typing-presentation";
import { createRelaySession } from "../relay/session";
import type { ChannelMessage } from "../relay/contracts";
import { ChannelTimeline } from "./ChannelTimeline";
import { agent, human, fixture } from "./typing-indicator-testing";
import { stubAvatarAnimationFetch } from "../profiles/avatar-animation-testing";

stubAvatarBrowserApis();

// Render the real timeline and rows; only the independent virtualizer's
// measurement contract is controlled in jsdom.
vi.mock("virtua", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    Virtualizer: forwardRef(function Virtualizer(
      {
        children,
        data = [],
      }: {
        children:
          | ReactNode
          | ((row: ChannelMessage, index: number) => ReactNode);
        data?: readonly ChannelMessage[];
      },
      ref,
    ) {
      useImperativeHandle(ref, () => ({
        viewportSize: 600,
        cache: [[], 40],
        findItemIndex: () => 0,
        getItemOffset: () => 0,
        scrollTo: vi.fn(),
        scrollToIndex: vi.fn(),
      }));
      return (
        <ol aria-label="Virtualized messages">
          {typeof children === "function" ? data.map(children) : children}
        </ol>
      );
    }),
  };
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.messageDensity;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("plays the visible compact retry portrait after a folded public failure", async () => {
  const transfer = stubAvatarAnimationFetch();
  document.documentElement.dataset.messageDensity = "compact";
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: no-preference)",
    addEventListener() {},
    removeEventListener() {},
  }));
  const loads: Array<{ src: string; onload: (() => void) | null }> = [];
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      onload = null;
      constructor() {
        loads.push(this);
      }
    },
  );
  const owner = createRelaySession(null);
  const live = fixture();
  const source = `https://community.test/media/${"9".repeat(64)}.webp`;
  const media = (url: string, size?: "small") =>
    size ? "still" : `protected:${url}`;
  const profile = { name: "Agent", picture: source, isAgent: true as const };
  (live.session.profiles.snapshot() as Map<string, typeof profile>).set(
    agent,
    profile,
  );
  const session = {
    ...owner.session,
    typing: live.session.typing,
    agentActivity: live.session.agentActivity,
    agentChoices: live.session.agentChoices,
    profiles: live.session.profiles,
    media,
  };
  const row = (
    id: string,
    createdAt: number,
    extra: Partial<ChannelMessage> = {},
  ): ChannelMessage => ({
    id,
    channelId: "channel",
    authorId: agent,
    replyParentId: "request",
    content: id,
    createdAt,
    mentions: [],
    participants: [],
    attachments: [],
    reactions: [],
    replyCount: 0,
    ...extra,
  });
  const rows = [
    row("request", 100, { authorId: human, replyParentId: undefined }),
    row("step", 101, { audience: "agents" }),
    row("failure", 102, { notice: "execution-failure" }),
    row("first-retry", 103),
    row("last-retry", 104),
  ];
  const withMembershipNote = [
    ...rows,
    row("membership", 105, {
      authorId: human,
      replyParentId: undefined,
      content: "",
      membership: { type: "member_joined", actor: human, target: agent },
    }),
  ];
  function LiveBubble({ messageId }: { messageId: string }) {
    useActivityTypingReplacement(
      {
        session,
        channelId: "channel",
        threadRootId: undefined,
        pubkey: agent,
        presence: true,
        requestId: "request",
        liveBubble: true,
        messageId,
      },
      true,
    );
    return null;
  }
  const timeline = (messageId: string, messages = rows) => (
    <ActivityIndicatorPresentation>
      <LiveBubble messageId={messageId} />
      <ChannelTimeline
        channelId="channel"
        scope="folded-response-avatar"
        queries={session}
        chatPresentation
        window={{
          channelId: "channel",
          rows: messages,
          status: "ready",
          hasMore: false,
          loadingOlder: false,
          freshness: "verified",
          error: undefined,
        }}
        onOpenLink={() => false}
      />
    </ActivityIndicatorPresentation>
  );
  const view = render(timeline("last-retry"));
  const animations = () =>
    view.container.querySelectorAll<HTMLImageElement>(
      'img[src^="blob:avatar-"]',
    );
  const cue = () =>
    view.container.querySelector(
      "[data-conversation-activity] [data-agent-response-preview]",
    );
  try {
    expect(
      screen.getByRole("button", { name: /Show activity history/ }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(view.container.querySelector('[data-message-id="step"]')).toBeNull();
    expect(
      view.container.querySelector('[data-message-id="failure"]'),
    ).toBeNull();
    const first = view.container.querySelector(
      '[data-message-id="first-retry"]',
    );
    const last = view.container.querySelector('[data-message-id="last-retry"]');
    expect(
      first?.querySelector("[data-highlight-surface]"),
    ).not.toHaveAttribute("data-stack-previous");
    expect(last?.querySelector("[data-highlight-surface]")).toHaveAttribute(
      "data-stack-previous",
      "true",
    );
    expect(loads).toHaveLength(0);
    live.update([], {
      local: [
        {
          scope: "test",
          agent,
          channelId: "channel",
          messageId: "request",
          threadRootId: "request",
          state: "working",
          startedAt: 1,
          step: { tool: "Thinking" },
        },
      ],
    });
    // The latest bubble owns the cue. An older bubble leaves it on the reply group.
    expect(cue()).toBeNull();
    view.rerender(timeline("last-retry", withMembershipNote));
    expect(cue()).toBeNull();
    expect(loads).toHaveLength(0);
    view.rerender(timeline("first-retry"));
    expect(cue()).toBeVisible();
    await waitFor(() => expect(loads).toHaveLength(1));
    expect(transfer.fetch).toHaveBeenCalledWith(`protected:${source}`, {
      signal: expect.any(AbortSignal),
    });
    expect(loads[0]?.src).toBe("blob:avatar-1");
    expect(animations()).toHaveLength(0);
    act(() => loads[0]?.onload?.());
    expect(animations()).toHaveLength(1);
    expect(animations()[0]?.closest("[data-message-id]")).toBe(first);
    expect(first?.querySelector('img[src="blob:avatar-1"]')).toBeVisible();
    expect(last?.querySelector('img[src^="blob:avatar-"]')).toBeNull();

    // The note separates the cue from the reply group, so the cue owns playback.
    view.rerender(timeline("first-retry", withMembershipNote));
    await waitFor(() => expect(animations()).toHaveLength(0));
    expect(transfer.revoke).toHaveBeenCalledWith("blob:avatar-1");
    expect(first?.querySelector('img[src="still"]')).toBeVisible();
    await waitFor(() => expect(loads).toHaveLength(2));
    act(() => loads[1]?.onload?.());
    expect(animations()).toHaveLength(1);
    expect(cue()).toContainElement(animations()[0] ?? null);

    live.update([], { local: [] });
    await waitFor(() => expect(animations()).toHaveLength(0));
    expect(transfer.revoke).toHaveBeenCalledWith("blob:avatar-2");
  } finally {
    view.unmount();
    owner.dispose();
  }
});
