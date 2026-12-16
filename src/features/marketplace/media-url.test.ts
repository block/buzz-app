import { expect, it } from "vitest";
import { bundledMediaUrl, listingImageUrl } from "./media-url";

it.each([
  "http://example.com/logo",
  "https://user@example.com/logo",
  "buzz-media:abc",
  "https://127.0.0.1/image",
  "https://[::1]/image",
  "https://localhost/image",
  "javascript:void(0)",
  "//example.com/logo",
])("falls back for unsupported listing media %s", (url) => {
  expect(listingImageUrl(url)).toBeUndefined();
  expect(bundledMediaUrl(url)).toBeUndefined();
});

it("allows bundled previews and HTTPS images without preloading remote video", () => {
  expect(listingImageUrl("/src/bundled/screenshots/buzz.acp.webp")).toBe(
    "/src/bundled/screenshots/buzz.acp.webp",
  );
  expect(bundledMediaUrl("./assets/demo.mp4")).toBe("./assets/demo.mp4");
  expect(listingImageUrl("https://example.com/image")).toBe(
    "https://example.com/image",
  );
  expect(bundledMediaUrl("https://example.com/video")).toBeUndefined();
});
