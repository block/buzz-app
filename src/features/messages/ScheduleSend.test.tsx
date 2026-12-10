// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  ScheduledSend,
  ScheduledSends,
  ScheduledSendsState,
} from "../relay/scheduled-sends";
import type { RelaySession } from "../relay/session";
import {
  requestScheduledEdit,
  ScheduleSend,
  ScheduleTimeDialog,
  useScheduledEditRequest,
} from "./ScheduleSend";

type Props = Partial<Parameters<typeof ScheduleSend>[0]> & {
  scheduled: ScheduledSends;
};
const noop = () => () => {};
const noChannels = { channels: [] };
const noProfiles = new Map();
// Only what the rendered list reads: no channels, profiles or agents.
const session = {
  channels: {
    ensureList: noop,
    subscribeList: noop,
    list: () => noChannels,
  },
  profiles: { subscribe: noop, snapshot: () => noProfiles },
  media: () => undefined,
} as unknown as RelaySession;
const Schedule = (props: Props) => (
  <ScheduleSend
    session={session}
    scope="test"
    onOpenLink={() => false}
    channelId="c1"
    disabled={false}
    onSchedule={() => {}}
    notify={() => {}}
    {...props}
  />
);

async function openList(
  user: ReturnType<typeof userEvent.setup>,
  count: number,
) {
  await user.click(screen.getByRole("button", { name: `${count} scheduled` }));
  await user.click(
    await screen.findByRole("menuitem", { name: /^Scheduled messages/ }),
  );
}

async function rowAction(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  index = 0,
) {
  const trigger = screen.getAllByRole("button", { name: "Message actions" })[
    index
  ];
  if (!trigger) throw new Error("Expected a Message actions button");
  await user.click(trigger);
  await user.click(await screen.findByRole("menuitem", { name }));
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const NOW = Math.floor(Date.now() / 1000);
const limits = {
  accepting: true,
  maxAhead: 120 * 86_400,
  maxPending: 100,
  window: 900,
  textRetention: 604_800,
  statusRetention: 2_592_000,
  maxContentLen: 393_216,
  maxLimit: 200,
  relaySelf: "a".repeat(64),
};

function scheduler(
  schedules: ScheduledSend[] = [],
  overrides: Partial<ScheduledSends> = {},
) {
  const state: ScheduledSendsState = { status: "ready", schedules };
  return {
    limits,
    snapshot: () => state,
    subscribe: () => () => {},
    refresh: vi.fn(async () => {}),
    reconnected: vi.fn(),
    schedule: vi.fn(async () => "d"),
    edit: vi.fn(async () => {}),
    reschedule: vi.fn(async () => {}),
    sendNow: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    scheduleAgain: vi.fn(async () => "d2"),
    ...overrides,
  } satisfies ScheduledSends;
}

const row = (partial: Partial<ScheduledSend>): ScheduledSend => ({
  id: "a".repeat(32),
  eventId: "e",
  createdAt: NOW,
  generation: 1,
  state: "pending",
  sendAt: NOW + 3600,
  channelId: "c1",
  message: {
    id: "m",
    pubkey: "p",
    created_at: NOW + 3600,
    kind: 9,
    tags: [["h", "c1"]],
    content: "see you Monday",
  },
  ...partial,
});

it("schedules from a custom local time chosen with the keyboard", async () => {
  const user = userEvent.setup();
  const onSchedule = vi.fn();
  render(<Schedule scheduled={scheduler()} onSchedule={onSchedule} />);
  screen.getByRole("button", { name: "Schedule message" }).focus();
  await user.keyboard("{Enter}");
  await user.click(
    await screen.findByRole("menuitem", { name: "Custom time…" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Schedule message",
  });
  expect(dialog).toHaveTextContent(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const date = screen.getByLabelText("Date");
  const time = screen.getByLabelText("Time");
  const later = new Date((NOW + 2 * 86_400) * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  await user.clear(date);
  await user.type(
    date,
    `${later.getFullYear()}-${pad(later.getMonth() + 1)}-${pad(later.getDate())}`,
  );
  await user.clear(time);
  await user.type(time, "09:30");
  await user.click(screen.getByRole("button", { name: "Schedule" }));
  expect(onSchedule).toHaveBeenCalledOnce();
  const at = new Date(onSchedule.mock.calls[0]?.[0] * 1000);
  expect([at.getDate(), at.getHours(), at.getMinutes()]).toEqual([
    later.getDate(),
    9,
    30,
  ]);
});

it("refuses a time beyond the community's limit", async () => {
  const user = userEvent.setup();
  render(<Schedule scheduled={scheduler()} />);
  await user.click(screen.getByRole("button", { name: "Schedule message" }));
  await user.click(
    await screen.findByRole("menuitem", { name: "Custom time…" }),
  );
  const date = screen.getByLabelText("Date");
  await user.clear(date);
  await user.type(date, "2999-01-01");
  expect(screen.getByRole("button", { name: "Schedule" })).toBeDisabled();
  expect(screen.getByText(/within 120 days/)).toBeInTheDocument();
});

it("is unavailable while the community is not accepting schedules, while cancel stays available", async () => {
  const user = userEvent.setup();
  const s = scheduler([row({})], { limits: { ...limits, accepting: false } });
  render(<Schedule scheduled={s} />);
  await user.click(screen.getByRole("button", { name: "1 scheduled" }));
  expect(
    await screen.findByRole("menuitem", { name: "Custom time…" }),
  ).toHaveAttribute("aria-disabled", "true");
  await user.click(
    screen.getByRole("menuitem", { name: /^Scheduled messages/ }),
  );
  await user.click(screen.getByRole("button", { name: "Message actions" }));
  await screen.findByRole("menuitem", { name: "Cancel scheduled message" });
  expect(
    screen.queryByRole("menuitem", { name: "Edit" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("menuitem", { name: "Send now" }),
  ).not.toBeInTheDocument();
  await user.click(
    screen.getByRole("menuitem", { name: "Cancel scheduled message" }),
  );
  expect(s.cancel).toHaveBeenCalledWith("a".repeat(32));
});

it("hides cancel when the relay stops serving the send-later descriptor while keeping copy available", async () => {
  const user = userEvent.setup();
  const unavailableState: ScheduledSendsState = {
    status: "ready",
    unavailable: true,
    schedules: [row({ state: "unknown" })],
  };
  const s = scheduler([], {
    limits: { ...limits, accepting: false },
    snapshot: () => unavailableState,
  });
  render(<Schedule scheduled={s} />);
  await openList(user, 1);
  await user.click(screen.getByRole("button", { name: "Message actions" }));
  expect(
    await screen.findByRole("menuitem", { name: "Copy text" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("menuitem", { name: "Cancel scheduled message" }),
  ).not.toBeInTheDocument();
});

function EditListener({ start }: { start: (item: ScheduledSend) => void }) {
  useScheduledEditRequest("c1", undefined, start);
  return null;
}

it("copies, recovers failed rows, and hands edits to the composer from their actions menus", async () => {
  const user = userEvent.setup();
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  const pendingRow = row({ id: "a".repeat(32) });
  const failedRow = row({
    id: "b".repeat(32),
    state: "failed",
    reason: "archived",
    message: {
      id: "m2",
      pubkey: "p",
      created_at: NOW - 60,
      kind: 9,
      tags: [["h", "c1"]],
      content: "archived note",
    },
  });
  const s = scheduler([pendingRow, failedRow]);
  const notify = vi.fn();
  const start = vi.fn();
  render(
    <>
      <Schedule scheduled={s} notify={notify} />
      <EditListener start={start} />
    </>,
  );

  await openList(user, 2);
  expect(
    screen.getByText("Not sent. The conversation was archived."),
  ).toBeInTheDocument();

  await rowAction(user, "Copy text", 1);
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("archived note"));
  expect(notify).toHaveBeenCalledWith("Copied");

  // Send now on the failed row schedules it again for now.
  await rowAction(user, "Send now", 1);
  await waitFor(() =>
    expect(s.scheduleAgain).toHaveBeenCalledWith(
      "b".repeat(32),
      expect.any(Number),
    ),
  );

  // Edit closes the list and gives the message to this conversation's composer.
  await rowAction(user, "Edit");
  expect(start).toHaveBeenCalledWith(pendingRow);
  await waitFor(() =>
    expect(screen.queryByText("see you Monday")).not.toBeInTheDocument(),
  );
});

it("hands an edit to the composer of its thread, or drops it when none takes it", () => {
  vi.useFakeTimers();
  const reply = row({ rootId: "r".repeat(64) });
  const start = vi.fn();
  function ThreadListener() {
    useScheduledEditRequest("c1", reply.rootId, start);
    return null;
  }
  const { unmount } = render(<ThreadListener />);
  act(() => requestScheduledEdit(reply));
  expect(start).toHaveBeenCalledWith(reply);
  unmount();

  // No composer for its conversation: the request expires, so a composer
  // opened later is not taken over.
  start.mockClear();
  act(() => requestScheduledEdit(reply));
  act(() => {
    vi.advanceTimersByTime(5_000);
  });
  render(<ThreadListener />);
  expect(start).not.toHaveBeenCalled();
});

it("refreshes through the release window without re-renders postponing the timer", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  const due = 1_800_000_000 + 30;
  const s = scheduler([row({ sendAt: due })]);
  const { rerender } = render(<Schedule scheduled={s} />);
  expect(s.refresh).toHaveBeenCalledTimes(1);

  await act(async () => {
    vi.advanceTimersByTime(50_000);
  });
  rerender(<Schedule scheduled={s} />);
  await act(async () => {
    vi.advanceTimersByTime(45_000);
  });
  expect(s.refresh).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "1 scheduled" }));
  await act(async () => {});
  fireEvent.click(
    screen.getByRole("menuitem", { name: /^Scheduled messages/ }),
  );
  expect(s.refresh).toHaveBeenCalledTimes(3);
});

it("labels past-due pending rows as sending now", async () => {
  const user = userEvent.setup();
  const pastDue = row({
    id: "c".repeat(32),
    sendAt: Math.floor(Date.now() / 1000) - 90,
  });
  const s = scheduler([pastDue]);
  render(<Schedule scheduled={s} />);

  await openList(user, 1);
  expect(screen.getByText("Sending now…")).toBeInTheDocument();
});

it("re-checks limits on channel switch and window focus only while not accepting", () => {
  const paused = scheduler([], { limits: { ...limits, accepting: false } });
  const { rerender } = render(<Schedule scheduled={paused} channelId="c1" />);
  expect(paused.refresh).toHaveBeenCalledTimes(1);

  rerender(<Schedule scheduled={paused} channelId="c2" />);
  expect(paused.refresh).toHaveBeenCalledTimes(2);

  fireEvent(window, new Event("focus"));
  expect(paused.refresh).toHaveBeenCalledTimes(3);

  const active = scheduler([], { limits: { ...limits, accepting: true } });
  const activeView = render(<Schedule scheduled={active} channelId="c1" />);
  expect(active.refresh).toHaveBeenCalledTimes(1);
  activeView.rerender(<Schedule scheduled={active} channelId="c2" />);
  fireEvent(window, new Event("focus"));
  expect(active.refresh).toHaveBeenCalledTimes(1);
});

it("keeps the exact send time when a reschedule leaves the fields untouched", async () => {
  const user = userEvent.setup();
  const initial = Math.floor((NOW + 3600) / 60) * 60 + 37;
  const confirm = vi.fn(async () => {});
  render(
    <ScheduleTimeDialog
      title="Reschedule"
      confirmLabel="Reschedule"
      initial={initial}
      maxAhead={limits.maxAhead}
      close={() => {}}
      confirm={confirm}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Reschedule" }));
  expect(confirm).toHaveBeenCalledWith(initial);
});

it("drops sent rows but keeps a failed one while it is scheduled again", async () => {
  const user = userEvent.setup();
  const pending = row({});
  const sent = row({
    id: "s".repeat(32),
    state: "sent",
    message: {
      id: "m2",
      pubkey: "p",
      created_at: NOW,
      kind: 9,
      tags: [["h", "c1"]],
      content: "already out",
    },
  });
  const retrying = row({
    id: "f".repeat(32),
    state: "failed",
    recovered: true,
    message: {
      id: "m3",
      pubkey: "p",
      created_at: NOW,
      kind: 9,
      tags: [["h", "c1"]],
      content: "being retried",
    },
  });
  render(<Schedule scheduled={scheduler([pending, sent, retrying])} />);

  await openList(user, 1);
  expect(screen.getByText("see you Monday")).toBeInTheDocument();
  expect(screen.getByText("being retried")).toBeInTheDocument();
  expect(screen.queryByText("already out")).not.toBeInTheDocument();
});
