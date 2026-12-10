import { describe, expect, it } from "vitest";
import type { Attachment } from "../relay/contracts";
import type { LinkPreviewRenderer } from "../conversation/contracts";
import { linkMediaRatio, railSize } from "./rail-size";

const image: Attachment = {
  url: "https://media.example.org/beach.png",
  kind: "image",
};
const file: Attachment = {
  url: "https://media.example.org/notes.pdf",
  kind: "file",
};

describe("railSize", () => {
  it("is large only for media link cards in a message without attachments", () => {
    expect(railSize({ attachments: [], links: [16 / 9, 1] })).toBe("large");
    expect(railSize({ attachments: [], links: [] })).toBe("small");
    expect(railSize({ attachments: [], links: [16 / 9, undefined] })).toBe(
      "small",
    );
    expect(railSize({ attachments: [image], links: [16 / 9] })).toBe("small");
    expect(railSize({ attachments: [file], links: [16 / 9] })).toBe("small");
  });
});

describe("linkMediaRatio", () => {
  const renderer = (
    media: LinkPreviewRenderer["media"],
    rail = true,
  ): LinkPreviewRenderer =>
    ({
      id: "frames",
      title: "Frames",
      matches: () => true,
      component: () => null,
      media,
      ...(rail ? { rail: true } : {}),
    }) as LinkPreviewRenderer;
  const url = "https://frames.example/1";

  it("declares a card media only for a rail renderer with a usable aspect", () => {
    expect(
      linkMediaRatio(
        renderer(() => ({ aspect: 1.5 })),
        url,
      ),
    ).toBe(1.5);
    expect(
      linkMediaRatio(
        renderer(() => ({ aspect: 9 })),
        url,
      ),
    ).toBe(2);
    expect(
      linkMediaRatio(
        renderer(() => ({ aspect: 1.5 }), false),
        url,
      ),
    ).toBeUndefined();
    expect(
      linkMediaRatio(
        renderer(() => undefined),
        url,
      ),
    ).toBeUndefined();
    expect(
      linkMediaRatio(
        renderer(() => ({ aspect: Number.NaN })),
        url,
      ),
    ).toBeUndefined();
    expect(
      linkMediaRatio(
        renderer(() => {
          throw new Error("broken");
        }),
        url,
      ),
    ).toBeUndefined();
  });
});
