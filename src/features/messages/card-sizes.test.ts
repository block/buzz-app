import { describe, expect, it, vi } from "vitest";
import type { LinkPreviewRenderer } from "../conversation/contracts";
import { type CardChoice, cardChoice, cardSize, largeRow } from "./card-sizes";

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

describe("the row rule", () => {
  const largeOnly: CardChoice = { small: false, large: 1.5, prefer: "small" };
  const flexible: CardChoice = { small: true, large: 1.5, prefer: "small" };
  const prefersLarge: CardChoice = { ...flexible, prefer: "large" };
  const smallOnly: CardChoice = {
    small: true,
    large: undefined,
    prefer: "small",
  };
  const sizes = (choices: CardChoice[]) => {
    const large = largeRow(choices);
    return choices.map((choice) => cardSize(choice, large));
  };

  it("is large when a card can only be large or prefers it, and upgrades every card that can be", () => {
    expect(sizes([largeOnly, flexible, smallOnly])).toEqual([
      "large",
      "large",
      "small",
    ]);
    expect(sizes([prefersLarge, flexible, smallOnly])).toEqual([
      "large",
      "large",
      "small",
    ]);
  });

  it("is small otherwise", () => {
    expect(sizes([flexible, smallOnly])).toEqual(["small", "small"]);
    expect(largeRow([undefined, smallOnly])).toBe(false);
  });
});
