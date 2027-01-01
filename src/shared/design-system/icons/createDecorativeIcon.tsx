import {
  forwardRef,
  type ComponentPropsWithoutRef,
  type ForwardRefExoticComponent,
  type RefAttributes,
} from "react";

/**
 * Every icon size, in pixels at the default text size, with how thick its
 * lines are on the icon's 24-unit grid. Bigger icons draw slightly thicker
 * lines on screen, but thicken less than they grow, so the sizes read as one
 * set. The `--icon-size-*` and `--icon-stroke-*` tokens hold the same pairs for
 * shared CSS that sizes an icon; check-icons.mjs keeps the two in step.
 */
export const ICON_STROKES = {
  12: 2,
  16: 2,
  20: 1.75,
  24: 1.5,
  32: 1.25,
} as const;
export type IconSize = keyof typeof ICON_STROKES;
/** A size, or `1em` to match the text an icon sits in. */
type IconLength = IconSize | "1em";

const iconStroke = (size: IconLength) =>
  ICON_STROKES[size === "1em" ? 16 : size];

/** What the artwork behind an icon receives. */
export type IconProps = Omit<ComponentPropsWithoutRef<"svg">, "stroke"> &
  RefAttributes<SVGSVGElement> & {
    color?: string;
    size?: string | number;
    title?: string;
  };
/** What a screen can set: a size, never a line thickness. */
type PublicIconProps = Omit<IconProps, "size" | "strokeWidth"> & {
  size?: IconLength;
};
type Artwork = ForwardRefExoticComponent<IconProps>;
type Icon = ForwardRefExoticComponent<PublicIconProps>;

type IntendedSize = Readonly<{ width: number; height: number }>;
export type IconDefinition =
  | Readonly<{ source: "tabler" }>
  | Readonly<{
      source: "custom";
      meaning: string;
      category: string;
      provenance: string;
      intendedSizes: readonly IntendedSize[];
    }>;

const ICON_DEFINITION = Symbol("buzz.iconDefinition");
export type DefinedIcon = Icon & { readonly [ICON_DEFINITION]: IconDefinition };

/** Defines every public icon's source and decorative-by-default behavior together. */
export function defineIcon(
  source: "tabler",
  IconComponent: Artwork,
): DefinedIcon;
export function defineIcon(
  source: "custom",
  IconComponent: Artwork,
  detail: Omit<Extract<IconDefinition, { source: "custom" }>, "source">,
): DefinedIcon;
export function defineIcon(
  source: IconDefinition["source"],
  IconComponent: Artwork,
  detail?: Omit<Extract<IconDefinition, { source: "custom" }>, "source">,
): DefinedIcon {
  const Defined = forwardRef<SVGSVGElement, PublicIconProps>(
    function DefinedIcon(
      { "aria-hidden": ariaHidden = true, size = "1em", ...props },
      ref,
    ) {
      return (
        <IconComponent
          ref={ref}
          aria-hidden={ariaHidden}
          size={typeof size === "number" ? `${size / 16}rem` : size}
          {...props}
          strokeWidth={iconStroke(size)}
        />
      );
    },
  ) as DefinedIcon;

  Object.defineProperty(Defined, ICON_DEFINITION, {
    value: source === "tabler" ? { source } : { source, ...detail },
  });
  return Defined;
}

export function getIconDefinition(value: unknown): IconDefinition | undefined {
  if (
    (typeof value !== "object" && typeof value !== "function") ||
    value === null
  )
    return undefined;
  return (value as Partial<DefinedIcon>)[ICON_DEFINITION];
}
