// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createRef, type ReactNode, useEffect, useRef, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ImageReviewStage } from "./ImageReviewStage";
import { MediaReviewFrame } from "./MediaReviewFrame";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The thread width each time the thread is first painted, read before the
// divider's own later measuring can correct it.
const painted: string[] = [];
function Thread({ shown }: { shown: boolean }) {
  const thread = useRef<HTMLElement>(null);
  useEffect(() => {
    const width = thread.current
      ?.closest<HTMLElement>('[role="dialog"]')
      ?.style.getPropertyValue("--secondary-panel-width");
    if (shown && width !== undefined) painted.push(width);
  }, [shown]);
  return <aside ref={thread} aria-label="Thread" />;
}

function open(
  children: ReactNode = <img alt="" />,
  video = createRef<HTMLVideoElement>(),
  commentsOpen = true,
) {
  const frame = createRef<HTMLElement>();
  const viewerFrame = (commentsOpen: boolean) => (
    <MediaReviewFrame
      title="mockup.png"
      label="Image viewer"
      isVideo={video.current !== null}
      video={video}
      frame={frame}
      origin={undefined}
      commentsOpen={commentsOpen}
      scope="one"
      sidebar={<Thread shown={commentsOpen} />}
      close={() => {}}
    >
      {children}
    </MediaReviewFrame>
  );
  const view = render(viewerFrame(commentsOpen));
  const show = (shown: boolean) => view.rerender(viewerFrame(shown));
  const threadWidth = () =>
    screen
      .getByRole("dialog", { name: "Image viewer" })
      .style.getPropertyValue("--secondary-panel-width");
  return { view, show, threadWidth };
}

// The viewer is as wide as `viewer.width`, and the thread's region as wide as
// the viewer says, or its 24rem default.
const viewer = { width: 1200 };
function measured() {
  viewer.width = 1200;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => viewer.width,
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const thread = this.querySelector(":scope > [data-panel-resize]")
        ? this.closest<HTMLElement>('[role="dialog"]')?.style.getPropertyValue(
            "--secondary-panel-width",
          )
        : undefined;
      const width =
        thread === undefined ? viewer.width : Number.parseFloat(thread) || 384;
      return { width } as DOMRect;
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
}

const divider = () =>
  screen.getByRole("separator", { name: "Resize media and thread" });

function Gallery() {
  const urls = ["https://fixture.test/one.png", "https://fixture.test/two.png"];
  const [selected, select] = useState("https://fixture.test/one.png");
  return (
    <ImageReviewStage
      attachments={urls.map((url) => ({ url, kind: "image" as const }))}
      selectedUrl={selected}
      media={(url) => url}
      select={select}
      onOpenLink={() => false}
    />
  );
}

it("resizes the thread from the divider and reopens at that width", () => {
  measured();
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

it("keeps the image and focus in place while arrow keys resize from the divider", () => {
  measured();
  const { threadWidth } = open(<Gallery />);
  divider().focus();
  const widths = [threadWidth()];
  for (const _ of [1, 2]) {
    fireEvent.keyDown(divider(), { key: "ArrowRight" });
    widths.push(threadWidth());
  }
  expect(new Set(widths).size).toBe(3);
  expect(screen.getByText("1 / 2")).toBeVisible();
  expect(divider()).toHaveFocus();
  // Away from the divider, the same key still moves through the gallery.
  fireEvent.keyDown(screen.getByRole("button", { name: /^Close/ }), {
    key: "ArrowRight",
  });
  expect(screen.getByText("2 / 2")).toBeVisible();
});

it("resizes without seeking when an arrow key is pressed on a video's divider", () => {
  measured();
  const video = { current: document.createElement("video") };
  video.current.currentTime = 10;
  const { threadWidth } = open(<span />, video);
  fireEvent.keyDown(divider(), { key: "ArrowRight" });
  expect(threadWidth()).not.toBe("");
  expect(video.current.currentTime).toBe(10);
});

it("fits a width saved in a wider window before the viewer first paints", () => {
  measured();
  const wide = open();
  fireEvent.keyDown(divider(), { key: "End" });
  expect(wide.threadWidth()).toBe("816px");
  wide.view.unmount();
  viewer.width = 870;
  painted.length = 0;
  const narrow = open();
  expect(painted).toEqual(["486px"]);
  // Hidden while the window shrinks again, the thread returns already fitted.
  narrow.show(false);
  viewer.width = 800;
  narrow.show(true);
  expect(painted).toEqual(["486px", "416px"]);
  // A wider window gets the saved width back.
  narrow.view.unmount();
  viewer.width = 1200;
  expect(open().threadWidth()).toBe("816px");
});
