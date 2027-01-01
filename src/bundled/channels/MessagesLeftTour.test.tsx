// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Context } from "@deepseek-ai/cordis";
import {
  ComposerScopeProvider,
  useComposerDockRef,
} from "../../features/messages/composer-overlay";
import {
  LayerAddressContext,
  type OpenLayer,
} from "../../features/messages/view-layer";
import { ToursService } from "../../features/tours/service";
import type { SeenStore } from "../../shared/design-system/ui/EducationHint";
import { MessagesLeftTour } from "./MessagesLeftTour";
import { SeenContext, ToursContext, messagesLeftTourKey } from "./seen-context";

const title = "Your messages moved left";
let marks: Set<string>;
let listeners: Set<() => void>;
let seen: SeenStore;
let tours: ToursService;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  // jsdom lays nothing out; a composer counts as on screen once it has a box.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
  marks = new Set();
  listeners = new Set();
  seen = {
    has: (key) => marks.has(key),
    mark: (key) => {
      marks.add(key);
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  tours = new ToursService(new Context(), seen);
  tours.declare({ key: messagesLeftTourKey, kind: "whats-new" });
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  delete document.documentElement.dataset.messageDensity;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function Composer() {
  return (
    <div ref={useComposerDockRef()}>
      <form data-message-composer="" />
    </div>
  );
}
function view(ready = true) {
  const conversation = { current: document.createElement("article") };
  const ui = (ready: boolean, open?: OpenLayer) => (
    <SeenContext.Provider value={seen}>
      <ToursContext.Provider value={tours}>
        <LayerAddressContext
          value={{
            open,
            show() {},
            dismiss() {},
            renderPanel: () => undefined,
          }}
        >
          <ComposerScopeProvider>
            <Composer />
            <MessagesLeftTour
              channelId="alpha"
              conversation={conversation}
              ready={ready}
            />
          </ComposerScopeProvider>
        </LayerAddressContext>
      </ToursContext.Provider>
    </SeenContext.Provider>
  );
  const mounted = render(ui(ready));
  return {
    ready: (next: boolean) => mounted.rerender(ui(next)),
    open: (layer?: OpenLayer) => mounted.rerender(ui(true, layer)),
  };
}
/** Long enough for the tours service to choose. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(2000));

test("waits for the composer to be in view, then shows once", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const page = view(false);
  await settle();
  expect(screen.queryByText(title)).toBeNull();
  page.ready(true);
  await settle();
  expect(screen.getByText(title)).toBeInTheDocument();
  // A thread drawn over the composer hides the card without ending it.
  page.ready(false);
  expect(screen.queryByText(title)).toBeNull();
  page.ready(true);
  await settle();
  await user.click(screen.getByRole("button", { name: "Got it" }));
  expect(screen.queryByText(title)).toBeNull();
  cleanup();
  view();
  await settle();
  expect(screen.queryByText(title)).toBeNull();
});

test.each<[string, OpenLayer]>([
  ["a details message", { channelId: "alpha", messageId: "brief" }],
  ["a panel", { channelId: "alpha", target: "pins" }],
])("steps aside while %s is open over the composer", async (_, layer) => {
  const page = view();
  await settle();
  expect(screen.getByText(title)).toBeInTheDocument();
  page.open(layer);
  await settle();
  expect(screen.queryByText(title)).toBeNull();
  page.open();
  await settle();
  expect(screen.getByText(title)).toBeInTheDocument();
});

test("stays away in Compact, where messages never moved, without using the day's turn", async () => {
  document.documentElement.dataset.messageDensity = "compact";
  view();
  await settle();
  expect(screen.queryByText(title)).toBeNull();
  expect(marks.size).toBe(0);
});
