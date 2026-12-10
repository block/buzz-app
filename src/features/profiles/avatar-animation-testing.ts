import { readFileSync } from "node:fs";
import { vi } from "vitest";

const animation = new Uint8Array(
  readFileSync("tests/fixtures/attachment-media/animated.webp"),
);

/** Serve a small, encoded WebP to the real playback check. */
export function stubAvatarAnimationFetch() {
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response(animation.slice(), {
        headers: {
          "Content-Type": "image/webp",
          "Content-Length": String(animation.length),
        },
      }),
  );
  vi.stubGlobal("fetch", fetch);
  return { fetch };
}
