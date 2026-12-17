import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  MarketplaceNavigation,
  MarketplaceData,
  type MarketplaceSnapshot,
  type RenderMarketplaceGroup,
  PAGE_ID,
  PLUGIN_ID,
} from "../bundled/community-marketplace/embedding";
import type { Sort } from "../bundled/community-marketplace/catalog";
import type { PagesReader } from "../features/pages/service";
import { isBundledContribution } from "../plugins/provenance";
import { OwnedContribution } from "../plugins/OwnedContribution";
import type { PluginInfo } from "../plugins/types";
import { Button } from "../shared/design-system/ui/Button";
import { InlineHeader } from "../shared/design-system/ui/Header";
import { EmptyState } from "../shared/design-system/ui/EmptyState";
import { StorefrontIcon } from "../shared/design-system/icons";

export { PLUGIN_ID as marketplacePluginId };

function useMarketplacePage(pages: PagesReader) {
  const entries = useSyncExternalStore(pages.subscribe, pages.snapshot);
  return entries.find(
    (entry) =>
      entry.pluginId === PLUGIN_ID &&
      entry.id === PAGE_ID &&
      isBundledContribution(entry),
  );
}

export function CommunityCatalogLoader({
  pages,
  publish,
}: {
  pages: PagesReader;
  publish(snapshot: MarketplaceSnapshot): void;
}) {
  const page = useMarketplacePage(pages);
  if (!page) return null;
  return (
    <OwnedContribution entry={page} registry={pages}>
      {({ component: Marketplace }) => (
        <MarketplaceData.Provider value={{ publish, indexOnly: true }}>
          <Marketplace />
        </MarketplaceData.Provider>
      )}
    </OwnedContribution>
  );
}

export function PluginsMarketplace({
  pages,
  plugin,
  busy,
  query,
  sort,
  full = false,
  renderGroup,
  snapshot,
  publish,
  onOpenListing,
  onCloseListing,
  slug: detailSlug,
  product = false,
  onEnable,
  onManage,
}: {
  pages: PagesReader;
  plugin: PluginInfo | undefined;
  busy: boolean;
  query?: string;
  full?: boolean;
  sort?: Sort | undefined;
  renderGroup?: RenderMarketplaceGroup | undefined;
  slug?: string;
  product?: boolean;
  snapshot?: MarketplaceSnapshot;
  publish?: ((snapshot: MarketplaceSnapshot) => void) | undefined;
  onOpenListing?: ((slug: string, label: string) => void) | undefined;
  onCloseListing?: () => void;
  onEnable(plugin: PluginInfo): void;
  onManage(id: string): void;
}) {
  const [slug, setSlug] = useState<string | null>(null);
  const page = useMarketplacePage(pages);
  const container = useRef<HTMLDivElement>(null);
  const shouldFocus = useRef(false);
  const open = (next: string | null, label?: string) => {
    if (next && onOpenListing) {
      onOpenListing(next, label ?? "Community Marketplace");
      return;
    }
    if (!next && onCloseListing) {
      onCloseListing();
      return;
    }
    if (next === slug) return;
    shouldFocus.current = true;
    setSlug(next);
  };
  useLayoutEffect(() => {
    if (!shouldFocus.current) return;
    shouldFocus.current = false;
    container.current?.scrollIntoView({ block: "start" });
    container.current?.focus({ preventScroll: true });
  });

  if (page) {
    return (
      <div ref={container} tabIndex={-1}>
        <OwnedContribution entry={page} registry={pages}>
          {({ component: Marketplace }) => (
            <MarketplaceNavigation.Provider
              value={{
                slug: detailSlug ?? slug,
                query,
                full,
                sort,
                renderGroup,
                open,
                manage: onManage,
                product,
              }}
            >
              <MarketplaceData.Provider value={{ snapshot, publish }}>
                <Marketplace />
              </MarketplaceData.Provider>
            </MarketplaceNavigation.Provider>
          )}
        </OwnedContribution>
      </div>
    );
  }

  return (
    <section aria-label="Community Plugins" className="flex flex-col gap-3">
      <InlineHeader size="large" level={2} title="Community Plugins" />
      <EmptyState
        icon={<StorefrontIcon size={24} />}
        title={
          plugin?.enabled ? "Marketplace unavailable" : "Marketplace is off"
        }
        description={
          plugin?.enabled
            ? undefined
            : "Browse plugins from public Git repositories and your community."
        }
        action={
          plugin && !plugin.enabled ? (
            <Button disabled={busy} onClick={() => onEnable(plugin)}>
              Enable Marketplace
            </Button>
          ) : undefined
        }
      />
    </section>
  );
}
