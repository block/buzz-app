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
import { MessageRow } from "./MessageRow";
import {
  TypingIndicator,
  useLiveConversationActivity,
} from "./TypingIndicator";
import {
  continuesMessageGroup,
  responseAvatarAnchors,
} from "./message-grouping";
import { agent, human, root, fixture } from "./typing-indicator-testing";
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

it.each(["timeline", "thread", "thread title"])(
  "keeps exactly one responding avatar in a compact %s",
  async (place) => {
    const thread = place === "thread";
    const title = place === "thread title";
    document.documentElement.dataset.messageDensity = "compact";
    const owner = createRelaySession(null);
    const live = fixture();
    const source = `https://community.test/media/${"9".repeat(64)}.webp`;
    const media = (url: string, size?: "small") =>
      size ? "still" : `protected:${url}`;
    const transfer = stubAvatarAnimationFetch();
    const profile = { name: "Agent", picture: source, isAgent: true as const };
    const session = { ...owner.session, ...live.session, media };
    (session.profiles.snapshot() as Map<string, typeof profile>).set(
      agent,
      profile,
    );
    const row = (
      id: string,
      authorId = agent,
      createdAt = 1,
    ): ChannelMessage => ({
      id,
      authorId,
      channelId: "channel",
      content: id,
      createdAt,
      mentions: [],
      participants: [],
      attachments: [],
      reactions: [],
      replyCount: 0,
      ...(thread ? { threadRootId: root } : {}),
    });
    const rows = [
      row("history"),
      row("request", human, 2),
      row("first", agent, 3),
      {
        ...row("last", agent, 4),
        ...(title && { threadTitle: true as const }),
      },
    ];
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    const loads: unknown[] = [];
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        decode = () => Promise.resolve();
        constructor() {
          loads.push(this);
        }
      },
    );
    function Conversation() {
      useActivityTypingReplacement(
        {
          session,
          channelId: "channel",
          threadRootId: thread ? root : undefined,
          pubkey: agent,
          requestId: "history",
          presence: true,
        },
        true,
      );
      const { agents, responding } = useLiveConversationActivity(
        session,
        "channel",
        thread ? root : undefined,
        false,
      );
      const anchors = responseAvatarAnchors(
        rows,
        responding.includes(agents[0] ?? "") ? agents[0] : undefined,
      );
      return (
        <>
          {rows.map((entry, index) => (
            <MessageRow
              key={entry.id}
              row={entry}
              responseAvatar={anchors.has(entry.id)}
              profile={entry.authorId === agent ? profile : undefined}
              agentPubkeys={new Set([agent])}
              session={session}
              media={media}
              onOpenLink={() => false}
              onOpenThread={() => {}}
              stackPrevious={continuesMessageGroup(rows[index - 1], entry)}
              stackNext={index === rows.length - 1 && agents[0] === agent}
              day={false}
              retry={undefined}
            />
          ))}
          <TypingIndicator
            inFlow
            session={session}
            channelId="channel"
            threadRootId={thread ? root : undefined}
            previousAuthor={agent}
          />
        </>
      );
    }
    const view = render(
      <ActivityIndicatorPresentation>
        <Conversation />
      </ActivityIndicatorPresentation>,
    );
    const animations = () => [
      ...view.container.querySelectorAll(`img[src="protected:${source}"]`),
    ];
    try {
      live.update([
        { pubkey: agent, channelId: "channel", threadRootId: "other-thread" },
      ]);
      await act(async () => {});
      expect(transfer.fetch).not.toHaveBeenCalledWith(
        `protected:${source}`,
        expect.anything(),
      );
      expect(loads).toHaveLength(0);
      live.update([
        {
          pubkey: agent,
          channelId: "channel",
          ...(thread ? { threadRootId: root } : {}),
        },
      ]);
      await waitFor(() => expect(animations()).toHaveLength(1));
      expect(animations()[0]?.closest("[data-message-id]")).toHaveAttribute(
        "data-message-id",
        title ? "last" : "first",
      );
      if (title)
        expect(animations()[0]?.closest("[data-thread-title]")).toBeTruthy();
      expect(
        view.container.querySelector(
          '[data-agent-response-preview] [role="img"]',
        )?.parentElement,
      ).toHaveClass("sr-only");
      // History is showing active work, but the follow-up at this avatar is queued.
      const covered = {
        agent,
        scope: "test",
        channelId: "channel",
        threadRootId: root,
        messageId: "history",
        state: "working" as const,
        step: { tool: "Thinking" },
        startedAt: 1,
      };
      const queued = {
        ...covered,
        messageId: "request",
        state: "waiting" as const,
      };
      live.update([], { local: [covered, queued] });
      expect(
        view.container.querySelector('[data-state="waiting"]'),
      ).toBeTruthy();
      expect(animations()).toHaveLength(0);
      live.update([], { local: [] });
      await waitFor(() => expect(animations()).toHaveLength(0));
      expect(
        view.container.querySelector(
          `[data-message-id="${title ? "last" : "first"}"] img[src="still"]`,
        ),
      ).not.toBeNull();
    } finally {
      view.unmount();
      owner.dispose();
    }
  },
);

it("plays the visible compact retry portrait after a folded public failure", async () => {
  stubAvatarAnimationFetch();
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
  const loads: unknown[] = [];
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode = () => Promise.resolve();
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
  const timeline = (messageId: string) => (
    <ActivityIndicatorPresentation>
      <LiveBubble messageId={messageId} />
      <ChannelTimeline
        channelId="channel"
        scope="folded-response-avatar"
        queries={session}
        chatPresentation
        window={{
          channelId: "channel",
          rows,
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
    view.container.querySelectorAll(`img[src="protected:${source}"]`);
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
    // The latest bubble owns the cue, and hides its portrait in compact rows,
    // so the reply group's portrait plays.
    expect(
      view.container.querySelector(
        "[data-conversation-activity] [data-agent-response-preview]",
      ),
    ).toBeNull();
    await waitFor(() => expect(animations()).toHaveLength(1));
    expect(animations()[0]?.closest("[data-message-id]")).toBe(first);
    // An older bubble leaves the cue on the reply group.
    view.rerender(timeline("first-retry"));
    expect(
      view.container.querySelector(
        "[data-conversation-activity] [data-agent-response-preview]",
      ),
    ).toBeTruthy();
    await waitFor(() => expect(animations()).toHaveLength(1));
    expect(animations()[0]?.closest("[data-message-id]")).toBe(first);
    expect(animations()[0]).toBeVisible();
    live.update([], { local: [] });
    await waitFor(() => expect(animations()).toHaveLength(0));
    expect(first?.querySelector('img[src="still"]')).toBeVisible();
  } finally {
    view.unmount();
    owner.dispose();
  }
});
