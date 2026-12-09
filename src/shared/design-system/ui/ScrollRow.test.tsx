// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ScrollRow } from "./ScrollRow";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  HTMLElement.prototype.setPointerCapture = () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function drawRow() {
  const open = vi.fn();
  render(
    <ScrollRow data-testid="row">
      <button type="button" onClick={open}>
        Card
      </button>
    </ScrollRow>,
  );
  const row = screen.getByTestId("row");
  Object.defineProperty(row, "scrollWidth", { value: 800 });
  Object.defineProperty(row, "clientWidth", { value: 400 });
  const card = screen.getByRole("button", { name: "Card" });
  // A mouse press on the card that moves past the slop, then lets go.
  const drag = () => {
    const at = { pointerId: 1, pointerType: "mouse", button: 0 };
    fireEvent.pointerDown(card, { ...at, clientX: 100 });
    fireEvent.pointerMove(card, { ...at, clientX: 60 });
    fireEvent.pointerUp(card, { ...at, clientX: 60 });
  };
  return { open, card, drag };
}

it("keeps the click a drag ends on from opening the card", () => {
  const { open, card, drag } = drawRow();
  drag();
  fireEvent.click(card, { detail: 1 });
  expect(open).not.toHaveBeenCalled();
});

it("opens the card from the keyboard after a drag that no click followed", () => {
  const { open, card, drag } = drawRow();
  drag();
  // Enter on a focused button dispatches a click with no press count.
  fireEvent.click(card, { detail: 0 });
  expect(open).toHaveBeenCalledOnce();
});

it("opens the card on a later click after a drag that no click followed", async () => {
  const { open, card, drag } = drawRow();
  drag();
  await new Promise((resolve) => setTimeout(resolve));
  fireEvent.click(card, { detail: 1 });
  expect(open).toHaveBeenCalledOnce();
});
