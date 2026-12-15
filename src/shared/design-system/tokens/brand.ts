/** Palette metadata for Appearance references and proposed plugin artwork. */
export const BRAND_SHADES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;
/** Canonical Appearance order; re-exported by shared/theme/accent.ts. */
export const ACCENTS = [
  "bee",
  "magenta",
  "iris",
  "cobalt",
  "citrus",
  "mono",
] as const;
/** Retained artwork palettes are independent of selectable Appearance accents. */
export const PALETTE_FAMILIES = [...ACCENTS, "flame", "jade"] as const;
/** Proposed artwork mapping uses existing theme-aware palette families independently
 * of the existing Appearance choices above. Keep the original token keys for older catalogs. */
export const BRAND_GRADIENTS = [
  {
    name: "Search & catch up",
    category: "catch-up",
    start: "blue-9",
    end: "cyan-9",
    compromise:
      "Blue to cyan separates search from the teal Communication icons.",
  },
  {
    name: "Communication",
    category: "communication",
    start: "cyan-9",
    end: "jade-9",
    compromise:
      "Cyan to jade gives Communication a teal/green identity distinct from Agents.",
  },
  {
    name: "Documents",
    category: "docs-files",
    start: "green-9",
    end: "jade-9",
    compromise:
      "Green to jade gives documents a cooler color than Work management.",
  },
  {
    name: "Work management",
    category: "productivity",
    start: "amber-9",
    end: "flame-9",
    compromise:
      "Golden amber to Flame gives Work management a warm sunset identity.",
  },
  {
    name: "Agents",
    category: "agents",
    start: "blue-9",
    end: "iris-9",
    compromise:
      "Existing Iris supplies violet beneath lighter blue in both themes.",
  },
  {
    name: "Engineering",
    category: "developer-tools-and-integrations",
    start: "orange-9",
    end: "flame-9",
    compromise:
      "Orange to the existing Flame fill gives Engineering a warm ember identity.",
  },
  {
    name: "Analytics",
    category: "data-insights",
    start: "citrus-9",
    end: "jade-9",
    compromise:
      "Citrus to jade separates charts from the darker green Documents icons.",
  },
  {
    name: "Community",
    category: "people-and-communities",
    start: "red-9",
    end: "magenta-9",
    compromise:
      "Red to existing Magenta gives Community a scarlet-to-rose identity.",
  },
  {
    name: "Customization",
    category: "customize",
    start: "iris-9",
    end: "purple-9",
    compromise:
      "Iris to purple keeps customization distinct from the pink in Just for fun.",
  },
  {
    name: "Just for fun",
    category: "agent-tools",
    start: "purple-9",
    end: "magenta-9",
    compromise:
      "Purple to the existing Magenta fill gives Just for fun a violet-to-rose identity.",
  },
] as const;
