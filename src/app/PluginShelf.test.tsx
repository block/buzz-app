// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PluginShelf } from "./PluginShelf";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("plays a card's only animated cover while the mouse is over it", () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as never);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(40);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(20);
  const view = render(
    <PluginShelf
      title="Shelf"
      description="Plugins"
      cards={[
        {
          product: "one",
          name: "One",
          icon: null,
          previewMedia: { artwork: "https://example.org/cover.webp" },
        },
      ]}
      onOpen={() => {}}
      onShowMore={() => {}}
    />,
  );
  const card = screen.getByRole("button", { name: "View One overview" });
  const pictures = () => view.container.querySelectorAll("img");
  fireEvent.load(pictures()[0] as Element);
  expect(pictures()).toHaveLength(0);

  for (const _ of [1, 2]) {
    fireEvent.pointerEnter(card, { pointerType: "mouse" });
    expect(pictures()).toHaveLength(1);
    fireEvent.pointerLeave(card);
    expect(pictures()).toHaveLength(0);
  }
});
