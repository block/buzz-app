// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MediaReviewFrame } from "./MediaReviewFrame";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open() {
  const frame = createRef<HTMLElement>();
  const view = render(
    <MediaReviewFrame
      title="mockup.png"
      label="Image viewer"
      isVideo={false}
      video={createRef<HTMLVideoElement>()}
      frame={frame}
      origin={undefined}
      commentsOpen
      scope="one"
      sidebar={<aside aria-label="Thread" />}
      close={() => {}}
    >
      <img alt="" />
    </MediaReviewFrame>,
  );
  const threadWidth = () =>
    screen
      .getByRole("dialog", { name: "Image viewer" })
      .style.getPropertyValue("--secondary-panel-width");
  return { view, threadWidth };
}

it("resizes the thread from the divider and reopens at that width", () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 1200,
  } as DOMRect);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const first = open();
  expect(first.threadWidth()).toBe("");
  // The widest thread still leaves the media its minimum room.
  fireEvent.keyDown(
    screen.getByRole("separator", { name: "Resize media and thread" }),
    { key: "End" },
  );
  expect(first.threadWidth()).toBe("816px");
  first.view.unmount();
  expect(open().threadWidth()).toBe("816px");
});
