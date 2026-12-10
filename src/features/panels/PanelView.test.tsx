// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PanelView } from "./PanelView";
import type { PanelProps, RegisteredPanel } from "./service";

afterEach(cleanup);

function counting() {
  const seen: PanelProps[] = [];
  function Content(props: PanelProps) {
    seen.push(props);
    const linkable = props.context?.canOpen("next") ?? false;
    return (
      <>
        <p>{`${props.target}:${linkable}`}</p>
        <p>{props.context?.rootId ?? "no-root"}</p>
        <button type="button" onClick={props.close}>
          Close
        </button>
        <button type="button" onClick={() => props.context?.open("next")}>
          Open
        </button>
        <button
          type="button"
          onClick={() => props.context?.push?.("child")}
          disabled={!props.context?.push}
        >
          Push
        </button>
        <button
          type="button"
          onClick={() =>
            props.context?.openMedia?.("m1", {
              url: "https://example.test/photo.png",
              kind: "image",
            })
          }
          disabled={!props.context?.openMedia}
        >
          Media
        </button>
      </>
    );
  }
  const panel = {
    id: "counting",
    title: "Counting",
    key: "fixture/counting",
    revision: "1",
    matches: () => false,
    component: Content,
  } as unknown as RegisteredPanel;
  return { panel, seen };
}

const channel = () => ({
  scope: "scope",
  channelId: "alpha",
  channelName: "Alpha",
  viewer: "a".repeat(64),
  relayUrl: "https://relay.test",
});
const stableCanOpen = () => true;
const context = (
  open = vi.fn(() => true),
  canOpen: (target: string) => boolean = stableCanOpen,
) => ({
  channelId: "alpha",
  canOpen,
  open,
});

it("keeps a panel idle when its host re-renders with fresh handlers, calling the newest", () => {
  const { panel, seen } = counting();
  const firstClose = vi.fn();
  const firstOpen = vi.fn(() => true);
  const view = render(
    <PanelView
      panel={panel}
      target="t"
      close={firstClose}
      context={context(firstOpen)}
      channelContext={channel()}
    />,
  );
  expect(seen).toHaveLength(1);
  // A tab change rebuilds every handler and an equal inline channel context.
  const close = vi.fn();
  const open = vi.fn(() => true);
  view.rerender(
    <PanelView
      panel={panel}
      target="t"
      close={close}
      context={context(open)}
      channelContext={channel()}
    />,
  );
  expect(seen).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(firstClose).not.toHaveBeenCalled();
  expect(firstOpen).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith("next");
  expect(seen[0]?.channelContext).toEqual(channel());
});

it("renders again when the target, channel or offered capabilities change", () => {
  const { panel, seen } = counting();
  const props = {
    panel,
    close: () => {},
    context: context(),
    channelContext: channel(),
  };
  const view = render(<PanelView {...props} target="t" />);
  view.rerender(<PanelView {...props} target="u" />);
  expect(seen).toHaveLength(2);
  expect(screen.getByText("u:true")).toBeInTheDocument();
  view.rerender(
    <PanelView
      {...props}
      target="u"
      channelContext={{ ...channel(), channelName: "Renamed" }}
    />,
  );
  expect(seen).toHaveLength(3);
  expect(seen[2]?.channelContext?.channelName).toBe("Renamed");
  expect(screen.getByRole("button", { name: "Push" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Media" })).toBeDisabled();
  const push = vi.fn(() => true);
  const openMedia = vi.fn(() => true);
  view.rerender(
    <PanelView
      {...props}
      target="u"
      channelContext={{ ...channel(), channelName: "Renamed" }}
      context={{ ...context(), rootId: "r1", push, openMedia }}
    />,
  );
  expect(seen).toHaveLength(4);
  expect(screen.getByText("r1")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Push" }));
  expect(push).toHaveBeenCalledWith("child");
  fireEvent.click(screen.getByRole("button", { name: "Media" }));
  expect(openMedia).toHaveBeenCalledWith("m1", {
    url: "https://example.test/photo.png",
    kind: "image",
  });
  // Panel availability changes reach render-time `canOpen` immediately, both
  // alone and in the same render as a target change.
  view.rerender(
    <PanelView
      {...props}
      target="u"
      context={context(undefined, () => false)}
    />,
  );
  expect(seen).toHaveLength(5);
  expect(screen.getByText("u:false")).toBeInTheDocument();
  view.rerender(
    <PanelView
      {...props}
      target="v"
      context={context(undefined, () => true)}
    />,
  );
  expect(seen).toHaveLength(6);
  expect(screen.getByText("v:true")).toBeInTheDocument();
  view.rerender(<PanelView {...props} target="v" channelContext={undefined} />);
  expect(seen).toHaveLength(7);
  expect(seen[6]?.channelContext).toBeUndefined();
});

it("still contains a panel's render error", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const panel = {
    id: "broken",
    title: "Broken",
    key: "fixture/broken",
    revision: "1",
    matches: () => false,
    component: () => {
      throw new Error("boom");
    },
  } as unknown as RegisteredPanel;
  render(<PanelView panel={panel} target="t" close={() => {}} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Error: boom");
  error.mockRestore();
});
