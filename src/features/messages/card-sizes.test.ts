import { describe, expect, it, vi } from "vitest";
import type { LinkPreviewRenderer } from "../conversation/contracts";
import { type CardChoice, cardChoice, cardSize } from "./card-sizes";

const renderer = (
  sizes: LinkPreviewRenderer["sizes"],
  rail = true,
): LinkPreviewRenderer =>
  ({
    id: "frames",
    title: "Frames",
    matches: () => true,
    component: () => null,
    sizes,
    ...(rail ? { rail: true } : {}),
  }) as LinkPreviewRenderer;
const url = "https://frames.example/1";
const choose = (sizes: LinkPreviewRenderer["sizes"]) =>
  cardChoice(renderer(sizes), url);

describe("cardChoice", () => {
  it("reads what a rail renderer declares, holding the aspect", () => {
    expect(choose(() => ({ large: { aspect: 9 } }))).toEqual({
      small: false,
      large: 2,
      prefer: "small",
    });
    expect(
      choose(() => ({ small: true, large: { aspect: 1.5 }, prefer: "large" })),
    ).toEqual({ small: true, large: 1.5, prefer: "large" });
  });

  it("is small only without a usable large, and ignores keys it doesn't know", () => {
    const smallOnly = { small: true, large: undefined, prefer: "small" };
    expect(choose(undefined)).toEqual(smallOnly);
    expect(choose(() => undefined)).toEqual(smallOnly);
    expect(choose(() => ({ large: { aspect: Number.NaN } }))).toEqual(
      smallOnly,
    );
    expect(
      choose(() => {
        throw new Error("broken");
      }),
    ).toEqual(smallOnly);
    expect(
      choose(
        () =>
          ({ small: true, huge: {}, prefer: "huge" }) as unknown as ReturnType<
            NonNullable<LinkPreviewRenderer["sizes"]>
          >,
      ),
    ).toEqual(smallOnly);
  });

  it("asks once per link, and only a rail renderer", () => {
    const sizes = vi.fn(() => ({ large: { aspect: 1 } }));
    const frames = renderer(sizes);
    cardChoice(frames, url);
    cardChoice(frames, url);
    expect(sizes).toHaveBeenCalledTimes(1);
    expect(cardChoice(renderer(sizes, false), url)).toBeUndefined();
    expect(sizes).toHaveBeenCalledTimes(1);
  });
});

describe("a card's size", () => {
  const flexible: CardChoice = { small: true, large: 1.5, prefer: "small" };

  it("is large when the card can only be large or prefers it", () => {
    expect(cardSize({ ...flexible, small: false })).toBe("large");
    expect(cardSize({ ...flexible, prefer: "large" })).toBe("large");
  });

  it("is small otherwise, whatever the cards beside it draw", () => {
    expect(cardSize(flexible)).toBe("small");
    expect(cardSize({ ...flexible, large: undefined })).toBe("small");
  });
});
