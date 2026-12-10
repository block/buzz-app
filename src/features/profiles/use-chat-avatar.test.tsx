// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useChatAvatar } from "./use-chat-avatar";
import { stubAvatarAnimationFetch } from "./avatar-animation-testing";

const media = (source: string, size?: "small") =>
  size ? `thumb:${source}` : `protected:${source}`;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function fixture({ reduced = false } = {}) {
  vi.stubGlobal("matchMedia", () => ({
    matches: reduced,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode = () => Promise.resolve();
    },
  );
  return stubAvatarAnimationFetch();
}
// The playback check remembers each source, so each case has its own.
const saved = (id: string) =>
  `https://community.test/media/${id.repeat(64)}.webp`;

it("plays the protected full-size animation only while responding", async () => {
  const network = fixture();
  const url = saved("a");
  const { result, rerender } = renderHook(
    ({ responding }) => useChatAvatar(url, media, responding),
    { initialProps: { responding: false } },
  );
  expect(result.current).toBe(`thumb:${url}`);
  expect(network.fetch).not.toHaveBeenCalled();
  rerender({ responding: true });
  await waitFor(() => expect(result.current).toBe(`protected:${url}`));
  rerender({ responding: false });
  expect(result.current).toBe(`thumb:${url}`);
});

it("stays still under reduced motion", async () => {
  const network = fixture({ reduced: true });
  const url = saved("b");
  const { result } = renderHook(() => useChatAvatar(url, media, true));
  await act(async () => {});
  expect(result.current).toBe(`thumb:${url}`);
  expect(network.fetch).not.toHaveBeenCalled();
});

it("keeps plain stills, unsupported fragments and unprotected media still", async () => {
  const network = fixture();
  const poster = saved("c").replace(".webp", ".png");
  for (const [value, resolver] of [
    [poster, media],
    [`${poster}#buzz-anim=%`, media],
    [`${poster}#unknown`, media],
    [saved("d"), (source: string) => source],
  ] as const) {
    const { result } = renderHook(() => useChatAvatar(value, resolver, true));
    await act(async () => {});
    expect(result.current).toBe(resolver(value, "small"));
  }
  expect(network.fetch).not.toHaveBeenCalled();
});
