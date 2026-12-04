import { expect, it, vi } from "vitest";
import type { GitHubCli } from "./gh";
import { releaseLinks } from "./release-links";

const release =
  "https://github.com/block/buzz-app/releases/download/pr%2B1/after.png";
const signed = "https://release-assets.githubusercontent.com/1/2?sig=1";
const answer = (name: string, url: string) => ({
  repository: { release: { releaseAssets: { nodes: [{ name, url }] } } },
});

it("asks GitHub for the asset's signed link once while it lasts", async () => {
  const gh = vi.fn(async () => answer("after.png", signed));
  const sign = releaseLinks(gh as unknown as GitHubCli);
  expect(await sign(release)).toBe(signed);
  expect(await sign(release)).toBe(signed);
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
