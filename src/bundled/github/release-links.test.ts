import { afterEach, expect, it, vi } from "vitest";
import type { GitHubCli } from "./gh";
import { releaseLinks } from "./release-links";

const release =
  "https://github.com/block/buzz-app/releases/download/pr%2B1/after.png";
const signed = "https://release-assets.githubusercontent.com/1/2?sig=1";
const answer = (name: string, url: string) => ({
  repository: { release: { releaseAssets: { nodes: [{ name, url }] } } },
});

afterEach(() => vi.useRealTimers());

it("shares a signed link while it lasts and renews before its JWT expires", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
  const exp = Date.now() / 1000 + 5 * 60;
  const token = (expires: number) =>
    `${signed}&jwt=header.${btoa(JSON.stringify({ exp: expires })).replace(/=+$/, "")}.signature`;
  const initial = token(exp);
  const renewed = token(exp + 5 * 60);
  const gh = vi
    .fn()
    .mockResolvedValueOnce(answer("after.png", initial))
    .mockResolvedValueOnce(answer("after.png", renewed));
  const sign = releaseLinks(gh as unknown as GitHubCli);
  expect(await Promise.all([sign(release), sign(release)])).toEqual([
    initial,
    initial,
  ]);
  vi.advanceTimersByTime(4 * 60_000);
  expect(await sign(release)).toBe(initial);
  expect(gh).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
    owner: "block",
    name: "buzz-app",
    tag: "pr+1",
    file: "after.png",
  });
  // Other links are not release assets.
  expect(
    await sign("https://github.com/block/buzz-app/blob/main/after.png"),
  ).toBeUndefined();
  expect(gh).toHaveBeenCalledOnce();
  // Leave time for the image request to finish before the five-minute expiry.
  vi.advanceTimersByTime(31_000);
  expect(await sign(release)).toBe(renewed);
  vi.advanceTimersByTime(2 * 60_000);
  expect(await sign(release)).toBe(renewed);
  expect(gh).toHaveBeenCalledTimes(2);
});

it("takes no link for another asset, and reads again after a failed read", async () => {
  const gh = vi
    .fn()
    .mockResolvedValueOnce(answer("after.png.zip", signed))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(answer("after.png", signed));
  const sign = releaseLinks(gh as unknown as GitHubCli);
  expect(await sign(release)).toBeUndefined();
  expect(await sign(release)).toBeUndefined();
  expect(await sign(release)).toBe(signed);
});
