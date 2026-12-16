// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useContext, useState } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReadingCovers } from "../../features/messages/use-reading";
import { asideLayout, WorkspaceRow } from "./WorkspaceRow";

let width = 1200;
const observers = new Set<(entries: ResizeObserverEntry[]) => void>();
class TestResizeObserver {
  constructor(private callback: (entries: ResizeObserverEntry[]) => void) {}
  observe() {
    observers.add(this.callback);
  }
  unobserve() {}
  disconnect() {
    observers.delete(this.callback);
  }
}
function resize(next: number) {
  width = next;
  act(() => {
    for (const callback of observers) callback([]);
  });
}

beforeEach(() => {
  width = 1200;
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, width, 600),
  );
});
afterEach(() => {
  cleanup();
  observers.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let covers: () => readonly DOMRect[] = () => [];
function Covers() {
  covers = useContext(ReadingCovers);
  return null;
}
/** A page whose header button drives the aside, as the contract asks. */
function Page({
  onOpenChange,
  onFloatingChange,
  arrives = false,
}: {
  onOpenChange?: (open: boolean) => void;
  onFloatingChange?: (floating: boolean) => void;
  /** The aside arrives after the row first measures. */
  arrives?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [present, setPresent] = useState(!arrives);
  return (
    <>
      <button type="button" onClick={() => setOpen(!open)}>
        Plan
      </button>
      <button type="button" onClick={() => setPresent(true)}>
        Add plan
      </button>
      <WorkspaceRow
        aside={
          present ? (
            <aside aria-label="Plan">
              <button type="button">Step</button>
              <input
                aria-label="Step name"
                onKeyDown={(event) => {
                  if (event.key === "Escape") event.preventDefault();
                }}
              />
              {createPortal(
                <button type="button">Portaled</button>,
                document.body,
              )}
            </aside>
          ) : undefined
        }
        width={undefined}
        open={open}
        // As a plugin passes it, with its aside.
        onOpenChange={
          present
            ? (next) => {
                onOpenChange?.(next);
                setOpen(next);
              }
            : undefined
        }
        onFloatingChange={onFloatingChange}
      >
        <div data-message-scroller>History</div>
        <button type="button">Composer</button>
        <Covers />
      </WorkspaceRow>
    </>
  );
}
const plan = () =>
  screen.queryByRole("complementary", { name: "Plan", hidden: true });

it("docks an aside only while its reader keeps the minimum width", () => {
  expect(asideLayout(920)).toEqual({ docked: true, width: 320 });
  expect(asideLayout(919)).toEqual({ docked: false, width: 320 });
  expect(asideLayout(300)).toEqual({ docked: false, width: 300 });
  expect(asideLayout(999, 400)).toEqual({ docked: false, width: 400 });
  expect(asideLayout(1000, 400)).toEqual({ docked: true, width: 400 });
});

it("docks the aside after the reader, which keeps its width beside it while shown", () => {
  render(<Page />);
  const box = plan()?.parentElement;
  const reader = screen.getByText("History").parentElement as HTMLElement;
  expect(box).toHaveAttribute("data-workspace-aside", "docked");
  expect(box).toHaveStyle({ inlineSize: "320px" });
  expect(reader.nextElementSibling).toBe(box);
  expect(reader.style.getPropertyValue("--timeline-aside-width")).toBe("320px");
  expect(reader).toHaveAttribute("data-aside-docked");
  expect(plan()).toBeVisible();
  expect(covers()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Plan" }));
  expect(plan()).not.toBeVisible();
  expect(reader.style.getPropertyValue("--timeline-aside-width")).toBe("");
  expect(reader).not.toHaveAttribute("data-aside-docked");
});

it("closes the aside as it floats and restores the docked state after", () => {
  const changes: boolean[] = [];
  const floats: boolean[] = [];
  render(
    <Page
      onOpenChange={(open) => changes.push(open)}
      onFloatingChange={(floating) => floats.push(floating)}
    />,
  );
  const reader = screen.getByText("History");
  expect(floats).toEqual([false]);
  resize(800);
  expect(changes).toEqual([false]);
  expect(floats).toEqual([false, true]);
  // A floating aside leaves the history its full width.
  expect(
    reader.parentElement?.style.getPropertyValue("--timeline-aside-width"),
  ).toBe("");
  expect(plan()?.parentElement).toHaveAttribute(
    "data-workspace-aside",
    "floating",
  );
  expect(plan()).not.toBeVisible();
  resize(1200);
  expect(changes).toEqual([false, true]);
  expect(floats).toEqual([false, true, false]);
  expect(plan()).toBeVisible();
  // A docked aside hidden by its page stays hidden when it docks again.
  fireEvent.click(screen.getByRole("button", { name: "Plan" }));
  resize(800);
  resize(1200);
  expect(plan()).not.toBeVisible();
  // The reader never remounts.
  expect(screen.getByText("History")).toBe(reader);
});

it("a resize moves the aside and wakes reading only when its place changes, and docks from the reported width", () => {
  render(<Page />);
  const history = screen.getByText("History");
  const row = history.parentElement?.parentElement as HTMLElement;
  const box = plan()?.parentElement as HTMLElement;
  let woken = 0;
  history.addEventListener("reading-positioned", () => woken++);
  const report = (inlineSize: number) =>
    act(() => {
      const entry = {
        target: row,
        borderBoxSize: [{ inlineSize, blockSize: 600 }],
      } as unknown as ResizeObserverEntry;
      for (const callback of observers) callback([entry]);
    });
  // The observer's first reports leave the aside where its effect put it.
  for (let index = 0; index < 3; index += 1) report(1200);
  expect(woken, "reading woken").toBe(0);
  expect(box.style.getPropertyValue("--aside-top")).toBe("0px");
  placeHistoryAt(40);
  report(1200);
  expect(woken).toBe(1);
  expect(box.style.getPropertyValue("--aside-top")).toBe("40px");
  report(1200);
  expect(woken).toBe(1);
  // The measured width is still 1200; the report's own width floats it.
  report(800);
  expect(box).toHaveAttribute("data-workspace-aside", "floating");
});

/** A reader that shows its history once loaded, and can replace it. */
function Loading() {
  const [history, setHistory] = useState<string>();
  return (
    <WorkspaceRow
      aside={<aside aria-label="Plan" />}
      width={undefined}
      open={undefined}
      onOpenChange={undefined}
      onFloatingChange={undefined}
    >
      <button type="button" onClick={() => setHistory("First")}>
        Load
      </button>
      <button type="button" onClick={() => setHistory("Second")}>
        Replace
      </button>
      {history && (
        <div key={history} data-message-scroller>
          {history}
        </div>
      )}
    </WorkspaceRow>
  );
}
function placeHistoryAt(top: number) {
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(
    function (this: HTMLElement) {
      return this.hasAttribute("data-message-scroller")
        ? new DOMRect(0, top, width, 600 - top)
        : new DOMRect(0, 0, width, 600);
    },
  );
}
const asideTop = () =>
  plan()?.parentElement?.style.getPropertyValue("--aside-top");

it("places a history that appears later at its first resize report", async () => {
  render(<Loading />);
  placeHistoryAt(40);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
  });
  const history = screen.getByText("First");
  let woken = 0;
  history.addEventListener("reading-positioned", () => woken++);
  expect(asideTop(), "not placed while the history mounts").toBe("");
  resize(width);
  expect(asideTop()).toBe("40px");
  expect(woken).toBe(1);
  resize(width);
  expect(woken).toBe(1);
});

it("places a replaced history at the old one's last resize report", async () => {
  render(<Loading />);
  placeHistoryAt(40);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
  });
  resize(width);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
  });
  const replaced = screen.getByText("Second");
  let woken = 0;
  replaced.addEventListener("reading-positioned", () => woken++);
  // At the same place, the new history still wakes its own reading once.
  resize(width);
  expect(asideTop()).toBe("40px");
  expect(woken).toBe(1);
  placeHistoryAt(64);
  resize(width);
  expect(asideTop()).toBe("64px");
  expect(woken).toBe(2);
});

it("hiding the aside wakes reading once and stops placing it", () => {
  render(<Page />);
  const history = screen.getByText("History");
  let woken = 0;
  history.addEventListener("reading-positioned", () => woken++);
  fireEvent.click(screen.getByRole("button", { name: "Plan" }));
  expect(woken).toBe(1);
  placeHistoryAt(40);
  resize(1200);
  expect(woken).toBe(1);
  expect(asideTop()).toBe("0px");
});

it("an aside that first measures narrow starts closed", () => {
  width = 700;
  const changes: boolean[] = [];
  const floats: boolean[] = [];
  render(
    <Page
      onOpenChange={(open) => changes.push(open)}
      onFloatingChange={(floating) => floats.push(floating)}
    />,
  );
  expect(changes).toEqual([false]);
  expect(floats).toEqual([true]);
  expect(plan()).not.toBeVisible();
});

it("a floating aside takes focus, covers reading, and closes alone on Escape or a press beside it", () => {
  width = 800;
  const changes: boolean[] = [];
  render(<Page onOpenChange={(open) => changes.push(open)} />);
  const toggle = screen.getByRole("button", { name: "Plan" });
  toggle.focus();
  fireEvent.click(toggle);
  const box = plan()?.parentElement as HTMLElement;
  expect(plan()).toBeVisible();
  expect(box).toHaveFocus();
  expect(covers()).toHaveLength(1);

  const outer = vi.fn();
  document.addEventListener("keydown", outer);
  fireEvent.keyDown(screen.getByRole("button", { name: "Step" }), {
    key: "Escape",
  });
  document.removeEventListener("keydown", outer);
  expect(outer).not.toHaveBeenCalled();
  expect(plan()).not.toBeVisible();
  expect(toggle).toHaveFocus();
  expect(covers()).toEqual([]);

  fireEvent.click(toggle);
  fireEvent.pointerDown(screen.getByRole("button", { name: "Step" }));
  expect(plan()).toBeVisible();
  fireEvent.pointerDown(screen.getByText("History"));
  expect(plan()).not.toBeVisible();
  expect(changes).toEqual([false, false, false]);
});

it("narrowing under an open aside closes it without taking focus", () => {
  render(<Page />);
  const composer = screen.getByRole("button", { name: "Composer" });
  composer.focus();
  resize(800);
  expect(plan()).not.toBeVisible();
  expect(composer).toHaveFocus();
});

it("an aside that arrives in a narrow row starts closed", () => {
  width = 800;
  const changes: boolean[] = [];
  render(<Page arrives onOpenChange={(open) => changes.push(open)} />);
  const composer = screen.getByRole("button", { name: "Composer" });
  composer.focus();
  fireEvent.click(screen.getByRole("button", { name: "Add plan" }));
  expect(changes).toEqual([false]);
  expect(plan()).not.toBeVisible();
});

it("the aside's own controls and popovers take Escape first", () => {
  width = 800;
  render(<Page />);
  fireEvent.click(screen.getByRole("button", { name: "Plan" }));
  expect(plan()).toBeVisible();
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Step name" }), {
    key: "Escape",
  });
  expect(plan()).toBeVisible();
  fireEvent.keyDown(screen.getByRole("button", { name: "Portaled" }), {
    key: "Escape",
  });
  expect(plan()).toBeVisible();
  fireEvent.keyDown(screen.getByRole("button", { name: "Step" }), {
    key: "Escape",
  });
  expect(plan()).not.toBeVisible();
});
