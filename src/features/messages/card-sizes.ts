import type { CardSizes } from "../conversation/contracts";

/** A link preview or attachment renderer, as far as its card's sizes go. */
type SizedRenderer<T> = Readonly<{
  rail?: true | undefined;
  sizes?: ((subject: T) => CardSizes | undefined) | undefined;
}>;

/** What a link's card can draw, as the host reads its renderer's `sizes`:
 * `large` is the large slot's width over its height, held. */
export type CardChoice = Readonly<{
  small: boolean;
  large: number | undefined;
  prefer: "small" | "large";
}>;

const smallOnly: CardChoice = {
  small: true,
  large: undefined,
  prefer: "small",
};

/** The large slot's width over its height, held to 0.6–2, or undefined when
 * the renderer gave no usable aspect. */
function heldAspect(aspect: number | undefined) {
  const ratio = aspect ?? 0;
  return ratio > 0 && Number.isFinite(ratio)
    ? Math.min(2, Math.max(0.6, ratio))
    : undefined;
}

function read<T>(renderer: SizedRenderer<T>, subject: T): CardChoice {
  try {
    const sizes = renderer.sizes?.(subject) ?? {};
    const large = heldAspect(sizes.large?.aspect);
    if (large === undefined) return smallOnly;
    return {
      small: sizes.small === true,
      large,
      prefer: sizes.prefer === "large" ? "large" : "small",
    };
  } catch {
    return smallOnly;
  }
}

// One call per claimed link or attachment: a card's size never changes once
// it has drawn.
const seen = new WeakMap<object, Map<string, CardChoice>>();

/** What the card a rail renderer draws for `subject`, a link's URL or an
 * attachment, can be; `key` names the subject, such as the attachment's URL.
 * A renderer without `rail` has no slot and gets undefined; one without a
 * usable `large` is small only. */
export function cardChoice<T>(
  renderer: SizedRenderer<T>,
  subject: T,
  key: string,
): CardChoice | undefined {
  if (!renderer.rail) return undefined;
  const byKey = seen.get(renderer) ?? new Map<string, CardChoice>();
  seen.set(renderer, byKey);
  const choice = byKey.get(key) ?? read(renderer, subject);
  byKey.set(key, choice);
  return choice;
}

/** The size a card draws: large when it can only be large or prefers it,
 * otherwise small. Only ever a size the card declared. */
export const cardSize = (choice: CardChoice) =>
  choice.large !== undefined && (!choice.small || choice.prefer === "large")
    ? "large"
    : "small";
