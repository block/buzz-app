// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Activity, StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createAgentActivity } from "../agents/activity";
import { createLocalAgentActivity } from "../agents/local-activity";
import type { ChannelMessage } from "../relay/contracts";
import type { RelaySession } from "../relay/session";
import { keypair, signed } from "../relay/testing";
import { createTyping } from "../relay/typing";
import {
  ActivityIndicatorPresentation,
  useReplacedTypers,
} from "../conversation/typing-presentation";
import { liveKeyReader, useActivityIndicator } from "./use-activity-indicator";

// Counts live state work, so a test can tell a cached key from a new one.
const counted = vi.hoisted(() => ({ reads: 0 }));
vi.mock("../agents/current-activity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agents/current-activity")>();
  return {
    ...actual,
    currentActivity: (...args: Parameters<typeof actual.currentActivity>) => {
      counted.reads += 1;
      return actual.currentActivity(...args);
    },
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const agent = keypair();
const viewer = keypair();
const epoch = 1_800_000_000;
const thread = "c".repeat(64);
const otherThread = "d".repeat(64);
const row = (id: string, threadRootId?: string): ChannelMessage => ({
  id,
  channelId: "here",
  ...(threadRootId ? { threadRootId, replyParentId: threadRootId } : {}),
  authorId: agent.pubkey,
  createdAt: 100,
  content: "",
  mentions: [],
  attachments: [],
  reactions: [],
  participants: [],
  replyCount: 0,
});
const pulse = (channelId: string, root?: string) =>
  signed(agent, {
    kind: 20002,
    content: "",
    tags: [["h", channelId], ...(root ? [["e", root, "", "reply"]] : [])],
    created_at: epoch,
  });

it("shows typing only in its own conversation and thread until it expires", () => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch * 1000);
  const typing = createTyping(
    viewer.pubkey,
    () => true,
    (listener) => listener(),
  );
  const session = { typing: typing.capability } as unknown as RelaySession;
  function Indicator(props: { label: string; message: ChannelMessage }) {
    const live = useActivityIndicator(session, props.message, true);
    return live ? <span>{props.label}</span> : null;
  }
  try {
    render(
      <>
        <Indicator label="Channel typing" message={row("top")} />
        <Indicator label="Thread typing" message={row("reply", thread)} />
      </>,
    );

    act(() =>
      typing.accept([pulse("elsewhere"), pulse("elsewhere", thread)], true),
    );
    expect(screen.queryByText("Channel typing")).toBeNull();
    expect(screen.queryByText("Thread typing")).toBeNull();
    act(() => typing.accept([pulse("here", otherThread)], true));
    expect(screen.queryByText("Thread typing")).toBeNull();

    act(() => typing.accept([pulse("here")], true));
    expect(screen.getByText("Channel typing")).toBeVisible();
    expect(screen.queryByText("Thread typing")).toBeNull();
    act(() => typing.accept([pulse("here", thread)], true));
    expect(screen.getByText("Thread typing")).toBeVisible();

    act(() => vi.advanceTimersByTime(8_000));
    expect(screen.queryByText("Channel typing")).toBeNull();
    expect(screen.queryByText("Thread typing")).toBeNull();
  } finally {
    typing.dispose();
  }
});

it("renders a live row again only when its live state changes, and starts over in each eligible scope", () => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch * 1000);
  const typing = createTyping(
    viewer.pubkey,
    () => true,
    (listener) => listener(),
  );
  const local = createLocalAgentActivity();
  const activity = createAgentActivity(
    true,
    () => {},
    () => true,
    undefined,
    undefined,
    { source: local.reader, scope: "test" },
  );
  const release = activity.queries.activate();
  const session = {
    typing: typing.capability,
    agentActivity: activity.queries,
  } as unknown as RelaySession;
  let renders = 0;
  const reply = row("reply", thread);
  function Indicator(props: { eligible: boolean; requestId?: string }) {
    renders += 1;
    const live = useActivityIndicator(
      session,
      reply,
      props.eligible,
      undefined,
      props.requestId,
    );
    return live ? <span>Thread typing</span> : null;
  }
  function Replaced() {
    const agents = useReplacedTypers(session, "here", thread);
    return <span>replaced: {[...agents].join(",")}</span>;
  }
  const view = (eligible: boolean, requestId?: string) => (
    <ActivityIndicatorPresentation>
      <Indicator eligible={eligible} {...(requestId ? { requestId } : {})} />
      <Replaced />
    </ActivityIndicatorPresentation>
  );
  try {
    const { rerender } = render(view(true));
    act(() => typing.accept([pulse("here", thread)], true));
    expect(screen.getByText("Thread typing")).toBeVisible();
    const shown = renders;

    // Work in another thread of the channel changes the channel's activity.
    const work = local.begin({
      scope: "test",
      agent: viewer.pubkey,
      channelId: "here",
      messageId: otherThread,
      threadRootId: otherThread,
    });
    act(() => work.started());
    act(() => work.step("Read", "notes.md"));
    act(() => work.step("Edit", "notes.md"));
    expect(renders).toBe(shown);
    expect(screen.getByText("Thread typing")).toBeVisible();
    expect(screen.getByText(`replaced: ${agent.pubkey}`)).toBeVisible();

    // A row that loses eligibility gives the typing indicator back.
    rerender(view(false));
    expect(screen.queryByText("Thread typing")).toBeNull();
    expect(screen.getByText("replaced:")).toBeVisible();
    rerender(view(true));
    expect(screen.getByText("Thread typing")).toBeVisible();

    act(() => vi.advanceTimersByTime(8_000));
    expect(screen.queryByText("Thread typing")).toBeNull();

    // With the same activity, a row eligible again for another request shows
    // that request's live state.
    const own = local.begin({
      scope: "test",
      agent: agent.pubkey,
      channelId: "here",
      messageId: "request-b",
      threadRootId: thread,
    });
    act(() => own.started());
    rerender(view(true, "request-a"));
    expect(screen.queryByText("Thread typing")).toBeNull();
    rerender(view(false, "request-a"));
    rerender(view(true, "request-b"));
    expect(screen.getByText("Thread typing")).toBeVisible();
  } finally {
    release();
    activity.dispose();
    typing.dispose();
  }
});

it("keeps nothing it reads before it opens or after it is released", () => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch * 1000);
  const typing = createTyping(
    viewer.pubkey,
    () => true,
    (listener) => listener(),
  );
  const local = createLocalAgentActivity();
  const activity = createAgentActivity(
    true,
    () => {},
    () => true,
    undefined,
    undefined,
    { source: local.reader, scope: "test" },
  );
  const release = activity.queries.activate();
  const session = {
    typing: typing.capability,
    agentActivity: activity.queries,
  } as unknown as RelaySession;
  const reader = liveKeyReader({
    source: session.typing,
    activitySource: session.agentActivity,
    row: row("reply", thread),
    participants: undefined,
    requestId: undefined,
  });
  try {
    typing.accept([pulse("here", thread)], true);
    local
      .begin({
        scope: "test",
        agent: agent.pubkey,
        channelId: "here",
        messageId: "request",
        threadRootId: thread,
      })
      .started();
    // Two reads with the same inputs read the live state twice, unless the
    // first one kept its key.
    const twice = () => {
      const reads = counted.reads;
      const keys = [reader.read(), reader.read()];
      return { keys, work: counted.reads - reads };
    };
    const before = twice();
    expect(JSON.parse(before.keys[0] ?? "")).toMatchObject({ live: true });
    expect(before).toEqual({ keys: [before.keys[0], before.keys[0]], work: 2 });

    reader.open();
    expect(twice()).toEqual({ keys: before.keys, work: 1 });

    reader.release();
    expect(twice()).toEqual({ keys: before.keys, work: 2 });
  } finally {
    release();
    activity.dispose();
    typing.dispose();
  }
});

/** A thread row live with typing, and pulses from others in another thread,
 * which leave the row's inputs as they were. */
function typingRow() {
  vi.useFakeTimers();
  vi.setSystemTime(epoch * 1000);
  const typing = createTyping(
    viewer.pubkey,
    () => true,
    (listener) => listener(),
  );
  const session = { typing: typing.capability } as unknown as RelaySession;
  const reply = row("reply", thread);
  function Indicator() {
    const live = useActivityIndicator(session, reply, true);
    return live ? <span>Thread typing</span> : null;
  }
  const elsewhere = () =>
    act(() =>
      typing.accept(
        [
          signed(keypair(), {
            kind: 20002,
            content: "",
            tags: [
              ["h", "here"],
              ["e", otherThread, "", "reply"],
            ],
            created_at: epoch,
          }),
        ],
        true,
      ),
    );
  return {
    session,
    reply,
    Indicator,
    start: () => act(() => typing.accept([pulse("here", thread)], true)),
    elsewhere,
    dispose: () => typing.dispose(),
  };
}

it("reuses its live key under StrictMode", () => {
  const live = typingRow();
  try {
    render(
      <StrictMode>
        <live.Indicator />
      </StrictMode>,
    );
    live.start();
    expect(screen.getByText("Thread typing")).toBeVisible();
    const reads = counted.reads;
    live.elsewhere();
    live.elsewhere();
    expect(counted.reads).toBe(reads);
  } finally {
    live.dispose();
  }
});

it("starts its key cache empty after a hidden row shows again, then reuses it", () => {
  const live = typingRow();
  const view = (mode: "visible" | "hidden") => (
    <Activity mode={mode}>
      <live.Indicator />
    </Activity>
  );
  try {
    const { rerender } = render(view("visible"));
    live.start();
    expect(screen.getByText("Thread typing")).toBeVisible();
    rerender(view("hidden"));
    const reads = counted.reads;

    // The row shows again with the same inputs: only an emptied cache reads
    // the live state again.
    rerender(view("visible"));
    expect(screen.getByText("Thread typing")).toBeVisible();
    expect(counted.reads).toBeGreaterThan(reads);
    const shown = counted.reads;
    live.elsewhere();
    live.elsewhere();
    expect(counted.reads).toBe(shown);
  } finally {
    live.dispose();
  }
});

it("renders a live row once when it mounts", () => {
  const live = typingRow();
  let renders = 0;
  function Counted() {
    renders += 1;
    const on = useActivityIndicator(live.session, live.reply, true);
    return on ? <span>Thread typing</span> : null;
  }
  try {
    live.start();
    render(<Counted />);
    expect(screen.getByText("Thread typing")).toBeVisible();
    expect(renders).toBe(1);
  } finally {
    live.dispose();
  }
});
