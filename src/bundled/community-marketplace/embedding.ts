import { createContext } from "react";
import type { Index, Listing, Sort } from "./catalog";

// Registered pages can outlive a refresh of the view module. Keep the host
// and the registered page on the same contexts across those refreshes.
export const PLUGIN_ID = "buzz.community-marketplace";
export const PAGE_ID = "marketplace";

export type MarketplaceSnapshot = {
  state: { index: Index; live: boolean } | null;
  community: readonly Listing[];
  communityPending: boolean;
};
export const MarketplaceData = createContext<{
  indexOnly?: boolean;
  snapshot?: MarketplaceSnapshot | undefined;
  publish?: ((snapshot: MarketplaceSnapshot) => void) | undefined;
} | null>(null);

export type RenderMarketplaceGroup = (
  title: string | undefined,
  listings: readonly (Pick<
    Listing,
    "slug" | "name" | "category" | "id" | "tagline"
  > & {
    verified: React.ReactNode;
    artwork: string | undefined;
    video: string | undefined;
    screenshots: readonly { url: string }[];
  })[],
  rows: (slugs?: ReadonlySet<string>) => React.ReactNode,
) => React.ReactNode;

export const MarketplaceNavigation = createContext<{
  full?: boolean;
  renderGroup?: RenderMarketplaceGroup | undefined;
  slug: string | null;
  product?: boolean;
  query?: string | undefined;
  sort?: Sort | undefined;
  open(slug: string | null, label?: string): void;
  manage(id: string): void;
} | null>(null);
