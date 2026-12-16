// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Profiler, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { createAgentActivity } from "../agents/activity";
import { createLocalAgentActivity } from "../agents/local-activity";
import type { ChannelMessage } from "../relay/contracts";
import type { RelaySession } from "../relay/session";
import type { MessageRowProps } from "./MessageRow";
import { ThreadPanel } from "./ThreadPanel";
import { row, stubThreadLayout, threadSession } from "./thread-panel-testing";

const renders = vi.hoisted(() => ({ previews: 0, threads: 0 }));
// Counts the preview renders that its memo comparison lets through, with the
// preview's own render function and comparison.
vi.mock("./ActivityGroupPreview", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./ActivityGroupPreview")>();
  const { memo } = await import("react");
  type Props = Parameters<typeof actual.ActivityGroupPreview>[0];
  const preview = actual.ActivityGroupPreview as unknown as {
    type: (props: Props) => ReactNode;
    compare: (before: Props, after: Props) => boolean;
  };
  return {
    ...actual,
    ActivityGroupPreview: memo((props: Props) => {
      renders.previews++;
      return preview.type(props);
    }, preview.compare),
  };
});
vi.mock("./use-reading", () => ({
  Reading: () => null,
  readingPositioned: () => {},
}));
vi.mock("../relay/react", () => {
  const profiles = new Map();
  return { useProfileGeneration: () => 0, useRowProfiles: () => profiles };
});
vi.mock("./MessageRow", () => ({
  MessageRow: ({ row }: MessageRowProps) => <article>{row.content}</article>,
}));
vi.mock("./MessageComposer", () => ({ MessageComposer: () => null }));
stubThreadLayout();

const openLink = () => false;
const countThread = () => {
  renders.threads++;
};
function setup(agentActivity?: RelaySession["agentActivity"]) {
  const thread = threadSession([], agentActivity);
  // A thread tab's host passes new callbacks each time it renders.
  const panel = () => (
    <Profiler id="thread" onRender={countThread}>
      <ThreadPanel
        session={thread.session}
        scope="test"
        channelName="C"
        channelId="c"
        messageId="root"
        close={() => {}}
        onResolvedRoot={() => {}}
        onOpenLink={openLink}
      />
    </Profiler>
  );
  const { rerender } = render(panel());
  return { ...thread, hostRenders: () => act(() => rerender(panel())) };
}

function agentActivity() {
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
  return {
    local,
    activity: activity.queries,
    /** Work by `agent` that answers `messageId`, in that message's thread. */
    work: (agent: string, messageId: string) =>
      local.begin({
        scope: "test",
        agent,
        channelId: "c",
        messageId,
        threadRootId: messageId,
      }),
    dispose: () => {
      release();
      activity.dispose();
    },
  };
}
/** Activity preview and thread renders while `change` and the timers it
 * starts run. */
async function rendersDuring(change: () => void) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const before = { ...renders };
    change();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    return {
      previews: renders.previews - before.previews,
      threads: renders.threads - before.threads,
    };
  } finally {
    vi.useRealTimers();
  }
}
const worker = "b".repeat(64);
const helper = "d".repeat(64);
const update = { authorId: worker, audience: "agents" } as const;
/** Replies to the root, a minute apart: a request where `extra` is empty. */
const rootRows = (entries: [string, Partial<ChannelMessage>][]) =>
  entries.map(([id, extra], index) => ({
    ...row(id, "root"),
    threadRootId: "root",
    createdAt: 60 * index,
    ...extra,
  }));
/** Two requests, each followed by its own collapsed run of updates. A reply
 * follows both runs, so neither preview owns a live indicator, which reads
 * the channel's work itself. */
const twoRuns = rootRows([
  ["first request", {}],
  ["first-a", update],
  ["first-b", update],
  ["first-c", update],
  ["second request", {}],
  ["second-a", update],
  ["second-b", update],
  ["thanks", {}],
]);
const firstDisclosure = () =>
  screen.getByRole("button", { name: /activity history:.*first-/ });

it("leaves activity previews unrendered when another thread's work takes steps", async () => {
  const f = agentActivity();
  try {
    const h = setup(f.activity);
    h.update(twoRuns);
    const elsewhere = f.work(helper, "elsewhere");
    act(() => elsewhere.started());
    const counted = await rendersDuring(() => {
      act(() => elsewhere.step("Read", "notes.md"));
      act(() => elsewhere.step("Edit", "notes.md"));
    });
    // The thread reads the whole channel's work, so it renders again.
    expect(counted.threads).toBeGreaterThan(0);
    expect(counted.previews).toBe(0);
  } finally {
    f.dispose();
  }
});

type Change = (
  h: ReturnType<typeof setup>,
  f: ReturnType<typeof agentActivity>,
) => void;
const replace = (id: string, patch: Partial<ChannelMessage>) =>
  twoRuns.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry));
/** `twoRuns` with a copy of row `id`, changed by `patch`, after or before it. */
const withRow = (id: string, patch: Partial<ChannelMessage>, before = false) =>
  twoRuns.flatMap((entry) => {
    const copy = { ...entry, ...patch };
    if (entry.id !== id) return [entry];
    return before ? [copy, entry] : [entry, copy];
  });
const changes: [string, Change][] = [
  ["latest row", (h) => h.update(withRow("first-c", { id: "first-d" }))],
  [
    "first row, paged in earlier,",
    (h) => h.update(withRow("first-a", { id: "first-0", createdAt: 30 }, true)),
  ],
  ["history", (h) => h.update(replace("first-a", { content: "Edited" }))],
  ["participants", (h) => h.update(replace("first-b", { authorId: helper }))],
  [
    "outcome",
    (_h, f) => {
      // Every update's reply link names the root, so both runs answer it.
      const work = f.work(worker, "root");
      act(() => work.started());
      act(() => work.finish({ ok: false, error: "Provider failed" }));
    },
  ],
];
it.each(changes)(
  "renders a preview again when its %s changes and keeps it collapsed or expanded",
  async (_name, change) => {
    for (const expanded of [false, true]) {
      const f = agentActivity();
      try {
        const h = setup(f.activity);
        h.update(twoRuns);
        if (expanded) fireEvent.click(firstDisclosure());
        const counted = await rendersDuring(() => change(h, f));
        expect(counted.previews).toBeGreaterThan(0);
        const disclosure = firstDisclosure();
        expect(disclosure.getAttribute("aria-expanded")).toBe(String(expanded));
      } finally {
        f.dispose();
        cleanup();
      }
    }
  },
);

it("skips both collapsed activity previews across ten host updates", async () => {
  const h = setup();
  h.update(twoRuns);
  const counted = await rendersDuring(() => {
    for (let update = 0; update < 10; update++) h.hostRenders();
  });
  expect(counted.threads).toBeGreaterThanOrEqual(10);
  expect(counted.previews).toBe(0);
});
