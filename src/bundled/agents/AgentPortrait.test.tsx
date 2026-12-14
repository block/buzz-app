// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { AgentCard, AgentPortrait } from "./AgentCard";

const relay = "https://relay.example.test";
const poster = `${relay}/media/${"a".repeat(64)}.png`;
const animation = `${relay}/media/${"b".repeat(64)}.png`;
const agent = {
  name: "Ada",
  picture: `${poster}#buzz-anim=${encodeURIComponent(animation)}`,
};
const proxied = (url: string) =>
  `/api/relay/${encodeURIComponent(relay)}/media?url=${encodeURIComponent(url)}`;

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
  vi.unstubAllGlobals();
});

function setup() {
  // The relay serves the animation as a fitting APNG.
  const apng = readFileSync("tests/fixtures/attachment-media/animated.png");
  vi.stubGlobal("fetch", async (url: string) =>
    url === proxied(animation) ? new Response(apng) : Response.json({}),
  );
  const decoded = vi.fn(() => Promise.resolve());
  HTMLImageElement.prototype.decode = decoded;
  return decoded;
}

it("plays an uploaded animation where the portrait is large", async () => {
  setup();
  const { container } = render(
    <AgentPortrait agent={agent} community={relay} animated />,
  );
  await waitFor(() =>
    expect(
      [...container.querySelectorAll("img")].map((img) =>
        img.getAttribute("src"),
      ),
    ).toEqual([
      proxied(poster.replace(/\.png$/, ".thumb.webp")),
      proxied(animation),
    ]),
  );
});

it("keeps the small still, and fetches no animation, elsewhere", async () => {
  const decoded = setup();
  const { container } = render(
    <AgentPortrait agent={agent} community={relay} />,
  );
  await waitFor(() =>
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      proxied(poster.replace(/\.png$/, ".thumb.webp")),
    ),
  );
  expect(decoded).not.toHaveBeenCalled();
});

it("waits to fetch a card's animation until the card is on screen", async () => {
  const decoded = setup();
  let show!: (visible: boolean) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(report: (entries: { isIntersecting: boolean }[]) => void) {
        show = (visible) => report([{ isIntersecting: visible }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  render(<AgentCard agent={agent} community={relay} />);
  act(() => show(false));
  await act(() => new Promise((settled) => setTimeout(settled, 20)));
  expect(decoded).not.toHaveBeenCalled();
  act(() => show(true));
  await waitFor(() => expect(decoded).toHaveBeenCalled());
});
