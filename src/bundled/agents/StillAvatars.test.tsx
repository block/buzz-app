// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentAvatarArtworkProvider } from "../../features/agents/AgentAvatarArtworkProvider";
import { animateAvatarsPreference } from "../../features/profiles/animate-avatars-preference";
import { ProfileBackdrop } from "../../features/profiles/ProfileBackdrop";
import { AgentCard } from "./AgentCard";

const inline = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const relay = "https://relay.example.test";
const stored = `${relay}/media/${"a".repeat(64)}.gif`;
const drawImage = vi.fn();

beforeEach(() => {
  drawImage.mockReset();
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  vi.stubGlobal("fetch", async () => Response.json({}));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as never);
});
afterEach(() => {
  cleanup();
  act(() => animateAvatarsPreference.set(true));
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** An agent's card, and the backdrop its details page draws. */
function show(picture: string) {
  const { container } = render(
    <AgentAvatarArtworkProvider>
      <AgentCard agent={{ name: "Ada", picture }} community={relay}>
        <button type="button">Message</button>
      </AgentCard>
      <ProfileBackdrop src={picture} />
    </AgentAvatarArtworkProvider>,
  );
  for (const image of container.querySelectorAll("img")) fireEvent.load(image);
  return {
    container,
    live: () =>
      [...container.querySelectorAll<HTMLElement>("img, [style]")].filter(
        (node) =>
          node.getAttribute("src") === picture ||
          node.style.backgroundImage.includes(picture),
      ).length,
    frames: () => container.querySelectorAll('canvas[data-loaded="true"]'),
  };
}

it.each(["https://elsewhere.example/ada.gif", inline])(
  "with Animate avatars off, draws only the first frame of %s",
  (picture) => {
    animateAvatarsPreference.set(false);
    const { container, live, frames } = show(picture);
    expect(live()).toBe(0);
    expect(frames().length).toBeGreaterThanOrEqual(2);
    expect(drawImage).toHaveBeenCalledTimes(frames().length);
    expect(container.querySelector("[data-avatar-fallback]")).toBeNull();
    // Turned back on, the picture shows as it did.
    act(() => animateAvatarsPreference.set(true));
    expect(live()).toBeGreaterThanOrEqual(2);
    expect(container.querySelector("canvas")).toBeNull();
  },
);

it("shows initials when the frame can't be drawn", () => {
  animateAvatarsPreference.set(false);
  drawImage.mockImplementation(() => {
    throw new DOMException("Broken", "InvalidStateError");
  });
  const { container, live, frames } = show("https://elsewhere.example/ada.gif");
  expect(live()).toBe(0);
  expect(frames()).toHaveLength(0);
  expect(container.querySelector("[data-avatar-fallback]")).toHaveTextContent(
    "A",
  );
});

it("draws nothing with Animate avatars on, or for a picture the relay stills", async () => {
  expect(show("https://elsewhere.example/ada.gif").live()).toBeGreaterThan(1);
  cleanup();
  animateAvatarsPreference.set(false);
  const { container } = render(
    <AgentAvatarArtworkProvider>
      <AgentCard agent={{ name: "Ada", picture: stored }} community={relay}>
        <button type="button">Message</button>
      </AgentCard>
    </AgentAvatarArtworkProvider>,
  );
  await vi.waitFor(() =>
    expect(container.querySelector("img")).toBeInTheDocument(),
  );
  expect(container.querySelector("canvas")).toBeNull();
  expect(drawImage).not.toHaveBeenCalled();
});
