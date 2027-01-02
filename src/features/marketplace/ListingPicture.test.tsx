import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PluginListingIcon } from "./PluginListingRow";
import { PluginMedia } from "./PluginMedia";

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as never);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(40);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(20);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const moving = "https://example.org/cover.webp";

it("rests an animated cover on a still frame except while playing", () => {
  const view = render(<PluginMedia images={[moving]} playing={false} />);
  const pictures = () => view.container.querySelectorAll("img");
  fireEvent.load(pictures()[0] as Element);
  expect(pictures()).toHaveLength(0);
  expect(view.container.querySelector("canvas")).not.toBeNull();

  view.rerender(<PluginMedia images={[moving]} playing />);
  expect(pictures()).toHaveLength(1);
  expect(view.container.querySelector("canvas")).not.toBeNull();

  view.rerender(<PluginMedia images={[moving]} playing={false} />);
  expect(pictures()).toHaveLength(0);
  expect(view.container.querySelector("canvas")).not.toBeNull();
});

it("removes an animated picture that fails to load", () => {
  const view = render(<PluginListingIcon logo={moving} />);
  fireEvent.error(view.container.querySelector("img") as Element);
  expect(view.container.querySelector("img, canvas")).toBeNull();
});

it("leaves a picture that can't move as an image", () => {
  const view = render(
    <PluginListingIcon logo="https://example.org/logo.png" />,
  );
  fireEvent.load(view.container.querySelector("img") as Element);
  expect(view.container.querySelector("img")).not.toBeNull();
  expect(view.container.querySelector("canvas")).toBeNull();
});

it("tries the animation again on the next hover after it fails", () => {
  const view = render(<PluginMedia images={[moving]} playing={false} />);
  fireEvent.load(view.container.querySelector("img") as Element);
  view.rerender(<PluginMedia images={[moving]} playing />);
  fireEvent.error(view.container.querySelector("img") as Element);
  expect(view.container.querySelector("img")).toBeNull();

  view.rerender(<PluginMedia images={[moving]} playing={false} />);
  view.rerender(<PluginMedia images={[moving]} playing />);
  expect(view.container.querySelector("img")).not.toBeNull();
});

it.each([
  "https://example.org/logo.svg?fallback=old.gif",
  "https://example.org/logo.svg#sample.webp",
  "/assets/bundled.webp",
])("leaves %s as an image", (src) => {
  const view = render(<PluginListingIcon logo={src} />);
  fireEvent.load(view.container.querySelector("img") as Element);
  expect(view.container.querySelector("canvas")).toBeNull();
});
