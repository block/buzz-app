// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SHIFT_GUARD_MS, useSearchHighlight } from "./use-search-highlight";

// jsdom lacks scrollIntoView; typed text reveals its highlighted row.
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

function Picker(props: {
  query: string;
  keys: readonly string[];
  open?: boolean;
  onChoose: (key: string) => void;
  followFirst?: boolean;
  guardShifts?: boolean;
  passOver?: (key: string) => boolean;
}) {
  const highlight = useSearchHighlight(props);
  return (
    <>
      <input aria-label="Search" onKeyDown={highlight.keyDown} />
      <div data-testid="rows" {...highlight.listProps}>
        {props.keys.map((key) => (
          <button type="button" key={key} {...highlight.rowProps(key)}>
            {key}
          </button>
        ))}
      </div>
    </>
  );
}

it("never keeps an Enter for a row that is not on screen yet", () => {
  const onChoose = vi.fn();
  const props = { query: "deploy on", onChoose, followFirst: true };
  // A passed-over row is highlighted only by a move.
  const passOver = (key: string) => key === "filter";
  const { rerender } = render(
    <Picker {...props} passOver={passOver} keys={["filter"]} />,
  );
  const field = screen.getByRole("textbox");
  fireEvent.keyDown(field, { key: "Enter" });
  rerender(
    <Picker {...props} passOver={passOver} keys={["filter", "message"]} />,
  );
  expect(onChoose).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onChoose).toHaveBeenLastCalledWith("message");
  fireEvent.keyDown(field, { key: "ArrowUp" });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onChoose).toHaveBeenLastCalledWith("filter");
});

it("ignores Enter just after the highlighted row shifts, but not after typing or a move", () => {
  vi.useFakeTimers();
  try {
    const onChoose = vi.fn();
    const props = { onChoose, followFirst: true, guardShifts: true };
    const { rerender } = render(<Picker {...props} query="d" keys={["dm"]} />);
    const field = screen.getByRole("textbox");
    const enter = () => fireEvent.keyDown(field, { key: "Enter" });
    rerender(<Picker {...props} query="de" keys={["design", "dev"]} />);
    enter();
    expect(onChoose).toHaveBeenLastCalledWith("design");
    // Handled, so the field does nothing else with it.
    rerender(<Picker {...props} query="de" keys={["deploy", "dev"]} />);
    expect(enter()).toBe(false);
    vi.advanceTimersByTime(SHIFT_GUARD_MS - 1);
    enter();
    expect(onChoose).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    enter();
    expect(onChoose).toHaveBeenLastCalledWith("deploy");
    rerender(<Picker {...props} query="de" keys={["demo", "dev"]} />);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    enter();
    expect(onChoose).toHaveBeenLastCalledWith("dev");
  } finally {
    vi.useRealTimers();
  }
});

it("chooses nothing for an Enter held since before the results arrived", () => {
  vi.useFakeTimers();
  try {
    const onChoose = vi.fn();
    const props = { query: "de", onChoose, guardShifts: true };
    const { rerender } = render(<Picker {...props} keys={[]} />);
    const field = screen.getByRole("textbox");
    fireEvent.keyDown(field, { key: "Enter" });
    rerender(<Picker {...props} keys={["design"]} />);
    vi.advanceTimersByTime(SHIFT_GUARD_MS);
    fireEvent.keyDown(field, { key: "Enter", repeat: true });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledExactlyOnceWith("design");
  } finally {
    vi.useRealTimers();
  }
});

it("highlights the first result to land after the pointer crossed a passed-over row", () => {
  const props = {
    query: "how",
    onChoose: vi.fn(),
    passOver: (key: string) => key === "ask",
  };
  const { rerender } = render(<Picker {...props} keys={["ask"]} />);
  const ask = screen.getByRole("button", { name: "ask" });
  fireEvent.pointerMove(ask, { clientX: 1, clientY: 1 });
  fireEvent.pointerMove(ask, { clientX: 2, clientY: 2 });
  fireEvent.pointerLeave(screen.getByTestId("rows"));
  rerender(<Picker {...props} keys={["message", "ask"]} />);
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  expect(props.onChoose).toHaveBeenCalledExactlyOnceWith("message");
});

it("keeps the highlight on the first row as results land, until it is moved", () => {
  const onChoose = vi.fn();
  const props = { query: "lau", onChoose, followFirst: true };
  const { rerender } = render(<Picker {...props} keys={["chat"]} />);
  const field = screen.getByRole("textbox");
  // Messages land above the chat: untouched, Enter opens what now leads.
  rerender(<Picker {...props} keys={["message", "chat"]} />);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onChoose).toHaveBeenLastCalledWith("message");
  // Passing the pointer over the chat returns to what led, not to the chat.
  onChoose.mockClear();
  const chat = screen.getByRole("button", { name: "chat" });
  fireEvent.pointerMove(chat, { clientX: 5, clientY: 5 });
  fireEvent.pointerMove(chat, { clientX: 6, clientY: 5 });
  fireEvent.pointerLeave(screen.getByTestId("rows"));
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onChoose).toHaveBeenLastCalledWith("message");
  // Once moved, the highlight keeps its row wherever that row goes.
  fireEvent.keyDown(field, { key: "ArrowDown" });
  rerender(<Picker {...props} keys={["channel", "message", "chat"]} />);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onChoose).toHaveBeenLastCalledWith("chat");
});

it("counts a real pointer move on the first row as moving it", () => {
  const onChoose = vi.fn();
  const props = { query: "lau", onChoose, followFirst: true };
  const { rerender } = render(<Picker {...props} keys={["chat", "dm"]} />);
  const chat = screen.getByRole("button", { name: "chat" });
  // The first event only records where the pointer rests.
  fireEvent.pointerMove(chat, { clientX: 5, clientY: 5 });
  fireEvent.pointerMove(chat, { clientX: 6, clientY: 5 });
  rerender(<Picker {...props} keys={["message", "chat", "dm"]} />);
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  expect(onChoose).toHaveBeenLastCalledWith("chat");
});

it("does not count rows moving under a resting pointer", () => {
  const onChoose = vi.fn();
  const props = { query: "lau", onChoose, followFirst: true };
  const { rerender } = render(<Picker {...props} keys={["chat", "dm"]} />);
  const chat = screen.getByRole("button", { name: "chat" });
  fireEvent.pointerMove(chat, { clientX: 5, clientY: 5 });
  // WebKit replays the event at the same place when rows move.
  rerender(<Picker {...props} keys={["message", "chat", "dm"]} />);
  fireEvent.pointerMove(screen.getByRole("button", { name: "message" }), {
    clientX: 5,
    clientY: 5,
  });
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  expect(onChoose).toHaveBeenLastCalledWith("message");
});
