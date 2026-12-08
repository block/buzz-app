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
import { afterEach, expect, it, vi } from "vitest";
import type {
  ScheduledSend,
  ScheduledSends,
  ScheduledSendsState,
} from "../relay/scheduled-sends";
import { ScheduledMessages, ScheduleSendMenu } from "./ScheduleSend";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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
  render(
    <ScheduleSendMenu
      scheduled={scheduler()}
      disabled={false}
      onSchedule={onSchedule}
    />,
  );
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
  render(
    <ScheduleSendMenu
      scheduled={scheduler()}
      disabled={false}
      onSchedule={() => {}}
    />,
  );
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
  render(
    <>
      <ScheduleSendMenu scheduled={s} disabled={false} onSchedule={() => {}} />
      <ScheduledMessages scheduled={s} channelId="c1" notify={() => {}} />
    </>,
  );
  expect(
    screen.getByRole("button", { name: "Schedule message" }),
  ).toHaveAttribute("aria-disabled", "true");
  await user.click(screen.getByRole("button", { name: "1 scheduled" }));
  expect(
    screen.queryByRole("button", { name: "Edit" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Send now" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Cancel message" }));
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
  render(
    <>
      <ScheduleSendMenu scheduled={s} disabled={false} onSchedule={() => {}} />
      <ScheduledMessages scheduled={s} channelId="c1" notify={() => {}} />
    </>,
  );
  expect(
    screen.getByRole("button", { name: "Schedule message" }),
  ).toHaveAttribute("aria-disabled", "true");
  await user.click(screen.getByRole("button", { name: "1 scheduled" }));
  expect(
    screen.queryByRole("button", { name: "Cancel message" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Copy text" })).toBeInTheDocument();
});

it("edits, cancels, and recovers failed rows with in-button copy feedback", async () => {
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
  render(<ScheduledMessages scheduled={s} channelId="c1" notify={() => {}} />);

  await user.click(screen.getByRole("button", { name: "2 scheduled" }));
  expect(
    screen.getByText("Not sent. The conversation was archived."),
  ).toBeInTheDocument();

  // Edit plain text on pending row.
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const box = screen.getByLabelText("Message");
  await user.clear(box);
  await user.type(box, "see you Tuesday");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(s.edit).toHaveBeenCalledWith("a".repeat(32), "see you Tuesday"),
  );

  // Copy text shows in-button "Copied" feedback without a toast.
  await user.click(screen.getByRole("button", { name: "Copy text" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("archived note"));
  expect(screen.getAllByText("Copied").length).toBeGreaterThan(0);

  // Send now on failed row triggers scheduleAgain.
  const sendNowButtons = screen.getAllByRole("button", { name: "Send now" });
  const failedSendNow = sendNowButtons[1];
  if (!failedSendNow) throw new Error("Expected failed row Send now button");
  await user.click(failedSendNow);
  await waitFor(() =>
    expect(s.scheduleAgain).toHaveBeenCalledWith(
      "b".repeat(32),
      expect.any(Number),
    ),
  );
});

it("refreshes through the release window without re-renders postponing the timer", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  const due = 1_800_000_000 + 30;
  const s = scheduler([row({ sendAt: due })]);
  const { rerender } = render(
    <ScheduledMessages scheduled={s} channelId="c1" notify={() => {}} />,
  );
  expect(s.refresh).toHaveBeenCalledTimes(1);

  await act(async () => {
    vi.advanceTimersByTime(50_000);
  });
  rerender(
    <ScheduledMessages scheduled={s} channelId="c1" notify={() => {}} />,
  );
  await act(async () => {
    vi.advanceTimersByTime(45_000);
  });
  expect(s.refresh).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "1 scheduled" }));
  expect(s.refresh).toHaveBeenCalledTimes(3);
});

it("labels past-due pending rows as sending now and adjusts the edit confirmation toast", async () => {
  const user = userEvent.setup();
  const notify = vi.fn();
  const pastDue = row({
    id: "c".repeat(32),
    sendAt: Math.floor(Date.now() / 1000) - 90,
  });
  const s = scheduler([pastDue]);
  render(<ScheduledMessages scheduled={s} channelId="c1" notify={notify} />);

  await user.click(screen.getByRole("button", { name: "1 scheduled" }));
  expect(screen.getByText("Sending now…")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Edit" }));
  const box = screen.getByLabelText("Message");
  await user.clear(box);
  await user.type(box, "edited past due");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(notify).toHaveBeenCalledWith("Updated and sending now"),
  );
});

it("re-checks limits on channel switch and window focus only while not accepting", () => {
  const paused = scheduler([], { limits: { ...limits, accepting: false } });
  const { rerender } = render(
    <ScheduledMessages scheduled={paused} channelId="c1" notify={() => {}} />,
  );
  expect(paused.refresh).toHaveBeenCalledTimes(1);

  rerender(
    <ScheduledMessages scheduled={paused} channelId="c2" notify={() => {}} />,
  );
  expect(paused.refresh).toHaveBeenCalledTimes(2);

  fireEvent(window, new Event("focus"));
  expect(paused.refresh).toHaveBeenCalledTimes(3);

  const active = scheduler([], { limits: { ...limits, accepting: true } });
  const activeView = render(
    <ScheduledMessages scheduled={active} channelId="c1" notify={() => {}} />,
  );
  expect(active.refresh).toHaveBeenCalledTimes(1);
  activeView.rerender(
    <ScheduledMessages scheduled={active} channelId="c2" notify={() => {}} />,
  );
  fireEvent(window, new Event("focus"));
  expect(active.refresh).toHaveBeenCalledTimes(1);
});
