import {
  type PluginCard,
  PluginCards,
  PluginShelfHeading,
  pluginCardPreviewSize,
  PluginInstalledBadge,
  listingMetadata,
  pluginPreviewSize,
} from "./PluginShelf";
import {
  ArrowSquareOutIcon,
  CaretRightIcon,
} from "../shared/design-system/icons";
import { PluginDetailHeader } from "./PluginDetailHeader";
import shelfStyles from "./PluginShelf.module.css";
import settingsStyles from "./Settings.module.css";
import { useEffect, useId, useState, type ReactNode } from "react";
import {
  loadPublisherCatalog,
  loadPublisherInstallCounts,
  publisherCatalogName,
  type PublisherMarketplaceListing,
} from "../features/marketplace/publisher-catalog";
import {
  PluginListingIcon,
  PluginListingRow,
} from "../features/marketplace/PluginListingRow";
import type { UrlPluginSource } from "../features/navigation/targets";
import type { Catalog } from "../plugins/types";
import { Accordion } from "../shared/design-system/ui/Accordion";
import { Avatar } from "../shared/design-system/ui/Avatar";
import { Button } from "../shared/design-system/ui/Button";
import { InlineHeader } from "../shared/design-system/ui/Header";
import { SettingsGroup } from "../shared/design-system/ui/SettingsGroup";
import { MarketplaceMediaCarousel } from "./MarketplaceDemo";
import { PluginReadme } from "./PluginReadme";
import {
  pluginCategoryDefinitions,
  pluginCategoryLabel,
  pluginCategoryIcon,
} from "./plugin-categories";

type Listings = Awaited<ReturnType<typeof loadPublisherCatalog>>;
const CATALOG_TIMEOUT_MS = 8_000;
let lastListings: Listings | null = null;
let catalogRequest: Promise<Listings> | undefined;

function requestPublisherCatalog() {
  if (catalogRequest) return catalogRequest;
  let deadline: number;
  const timedOut = new Promise<never>((_, reject) => {
    deadline = window.setTimeout(
      () => reject(new Error("Marketplace catalog timed out")),
      CATALOG_TIMEOUT_MS,
    );
  });
  catalogRequest = Promise.race([loadPublisherCatalog(), timedOut])
    .then((listings) => {
      lastListings = listings;
      return listings;
    })
    .finally(() => {
      window.clearTimeout(deadline);
      catalogRequest = undefined;
    });
  return catalogRequest;
}

export function PublisherCategoryIcon({
  category,
  size = 20,
}: {
  category: string;
  size?: number;
}) {
  const Icon = pluginCategoryIcon(category);
  return (
    <span
      aria-hidden="true"
      className={`${settingsStyles.pluginIcon} ${settingsStyles.publisherCategoryGlyph}`}
      data-category-glyph={
        pluginCategoryDefinitions.some(({ id }) => id === category) || undefined
      }
      data-category={category}
    >
      <Icon size={size} />
    </span>
  );
}

function PublisherPluginIcon({
  logo,
  category,
}: Pick<PublisherMarketplaceListing, "logo" | "category">) {
  return (
    <span className={settingsStyles.publisherPluginIcon} aria-hidden="true">
      <PublisherCategoryIcon category={category} />
      {logo && (
        <img
          key={logo}
          src={logo}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      )}
    </span>
  );
}

export function usePublisherCatalog(enabled: boolean) {
  const [listings, setListings] = useState<Listings | null>(() =>
    enabled ? lastListings : null,
  );
  const [unavailable, setUnavailable] = useState(false);
  const [retry, setRetry] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry starts a new catalog request.
  useEffect(() => {
    if (!enabled) return;
    if (lastListings) setListings(lastListings);
    let live = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const result = await requestPublisherCatalog();
        if (live) {
          setListings(result);
          setUnavailable(false);
        }
      } catch {
        if (live) {
          setUnavailable(true);
        }
      } finally {
        pending = false;
      }
    };
    void refresh();
    const onReturn = () => {
      if (!document.hidden) void refresh();
    };
    const timer = window.setInterval(onReturn, 15 * 60_000);
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [enabled, retry]);

  return {
    listings,
    unavailable,
    retryCatalog: () => {
      setUnavailable(false);
      setRetry((key) => key + 1);
    },
  };
}

export function PublisherPluginOverview({
  listing: item,
  action,
  provenance,
  bundled = false,
}: {
  listing: PublisherMarketplaceListing;
  bundled?: boolean;
  action?: ReactNode;
  provenance?: ReactNode;
}) {
  const titleId = useId();
  const category =
    pluginCategoryDefinitions.find(({ id }) => id === item.category)?.label ??
    item.category
      .replaceAll("-", " ")
      .replace(/^./, (first) => first.toUpperCase());
  const maintainers = item.maintainers?.length
    ? item.maintainers
    : item.owner
      ? [{ name: item.owner, github: undefined }]
      : [];
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <div
        className={settingsStyles.publisherProductHero}
        data-media={
          item.artwork || item.demo || item.screenshots?.length ? "" : undefined
        }
      >
        <div className="grid content-start gap-4 self-end">
          <PluginDetailHeader
            id={titleId}
            name={item.name}
            description={item.tagline}
            icon={
              bundled ? (
                <PublisherPluginIcon
                  logo={item.logo}
                  category={item.category}
                />
              ) : null
            }
            provenance={
              <>
                {provenance}
                <span className={settingsStyles.pluginInstallBadge}>
                  {publisherCatalogName}
                </span>
              </>
            }
          />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {action}
            {item.docsUrl && (
              <Button
                variant="link"
                size="text"
                nativeButton={false}
                role="link"
                render={
                  <a href={item.docsUrl} target="_blank" rel="noreferrer" />
                }
              >
                Docs
                <ArrowSquareOutIcon size={14} aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
        <MarketplaceMediaCarousel key={item.slug} listing={item} />
      </div>
      {(category || maintainers.length > 0 || item.sourceUrl) && (
        <div className="flex flex-wrap items-start gap-x-6 gap-y-3 border-t border-standard pt-3">
          {(category || maintainers.length > 0) && (
            <dl className="m-0 flex min-w-0 flex-wrap gap-x-5 gap-y-2 text-body-sm">
              {category && (
                <div className="flex flex-wrap items-center gap-x-2">
                  <dt className="text-metadata">Category</dt>
                  <dd className="m-0 flex items-center gap-1">
                    {!bundled && (
                      <span
                        className={`${settingsStyles.publisherPluginIcon} size-6 shrink-0`}
                      >
                        <PublisherCategoryIcon
                          category={item.category}
                          size={14}
                        />
                      </span>
                    )}
                    {category}
                  </dd>
                </div>
              )}
              {maintainers.length > 0 && (
                <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                  <dt className="text-metadata">Maintainers</dt>
                  <dd className="m-0 flex min-w-0 flex-wrap gap-x-3 gap-y-1">
                    {maintainers.map(({ name, github }) => {
                      const profile = github && `https://github.com/${github}`;
                      const person = (
                        <span
                          key={name}
                          className="inline-flex min-w-0 items-center gap-1"
                        >
                          <Avatar
                            alt=""
                            fallback={name}
                            size="tiny"
                            src={profile ? `${profile}.png?size=64` : undefined}
                          />
                          <span className="break-words">
                            {github ? `@${github}` : name}
                          </span>
                        </span>
                      );
                      return profile ? (
                        <Button
                          key={name}
                          variant="link"
                          size="text"
                          nativeButton={false}
                          role="link"
                          render={
                            <a
                              href={profile}
                              target="_blank"
                              rel="noreferrer"
                            />
                          }
                        >
                          {person}
                        </Button>
                      ) : (
                        person
                      );
                    })}
                  </dd>
                </div>
              )}
            </dl>
          )}
          {item.sourceUrl && (
            <Button
              variant="link"
              size="text"
              nativeButton={false}
              role="link"
              render={
                <a href={item.sourceUrl} target="_blank" rel="noreferrer" />
              }
            >
              Source
              <ArrowSquareOutIcon size={14} aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
      {!!item.setup?.length && (
        <Accordion
          key={item.slug}
          variant="section"
          items={[
            {
              value: "setup",
              title: "Setup",
              content: (
                <ol className="m-0 grid list-decimal gap-2 pl-5 text-body-sm">
                  {item.setup.map(({ title, detail }) => (
                    <li
                      key={JSON.stringify([title, detail])}
                      className="break-words"
                    >
                      <span className="font-medium">{title}</span>
                      {detail && <p className="m-0 text-secondary">{detail}</p>}
                    </li>
                  ))}
                </ol>
              ),
            },
          ]}
        />
      )}
      {item.description && (
        <PluginReadme text={item.description} previewRem={10} />
      )}
    </section>
  );
}

export function usePublisherInstallCounts(
  enabled: boolean,
  browseOrder: string,
) {
  const [installCounts, setInstallCounts] =
    useState<ReadonlyMap<string, number>>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh on sort changes.
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void loadPublisherInstallCounts()
      .catch(() => new Map<string, number>())
      .then((counts) => {
        if (live) setInstallCounts(counts);
      });
    return () => {
      live = false;
    };
  }, [browseOrder, enabled]);
  return installCounts;
}

export function publisherSearchMatcher(query: string) {
  const words = query.trim().toLowerCase().split(/\s+/);
  return (item: PublisherMarketplaceListing) => {
    const text = [
      item.name,
      item.tagline,
      item.owner,
      item.category,
      pluginCategoryLabel(item.category),
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  };
}

export function PublisherMarketplace({
  data,
  slug,
  catalog,
  query = "",
  onOpen,
  onInstall,
  onManage,
  product = false,
  browseOrder,
  view = "rows",
  browseControls,
  renderShelves,
  installCounts,
  onShowMore,
  category,
  excludeIds = [],
  leadingCards = [],
  onOpenLeading,
  onBrowseCategory,
  productAction,
}: {
  data: ReturnType<typeof usePublisherCatalog>;
  slug: string | null;
  catalog: Catalog;
  query?: string;
  onOpen(slug: string | null, trigger?: HTMLElement): void;
  onInstall(slug: string, source: UrlPluginSource): void;
  onManage(id: string): void;
  product?: boolean;
  browseOrder?: "popularity" | "alphabetical" | undefined;
  view?: "cards" | "rows";
  browseControls?: ReactNode;
  renderShelves?: (() => ReactNode) | undefined;
  installCounts?: ReadonlyMap<string, number> | undefined;
  onShowMore?: (() => void) | undefined;
  category?: string | undefined;
  excludeIds?: string[] | undefined;
  leadingCards?: (PluginCard & { id: string })[] | undefined;
  onOpenLeading?: (product: string, trigger: HTMLButtonElement) => void;
  onBrowseCategory?: ((category: string) => void) | undefined;
  productAction?: ReactNode;
}) {
  const { unavailable, retryCatalog } = data;
  const listings = data.listings ?? [];
  const item = slug
    ? listings.find((listing) => listing.slug === slug)
    : undefined;
  const installedIds = new Set(
    catalog.plugins.map(({ manifest }) => manifest.id),
  );
  const bundledIds = new Set(
    catalog.plugins
      .filter((plugin) => plugin.source === "bundled")
      .map(({ manifest }) => manifest.id),
  );
  const pluginAction = (
    listing: PublisherMarketplaceListing,
    inline = false,
    hovered = false,
  ) => {
    const installed = installedIds.has(listing.artifact.id);
    const label = installed ? "Manage" : "Install";
    return (
      <Button
        size="sm"
        variant={hovered || (!inline && !installed) ? "prominent" : "subtle"}
        aria-label={inline ? `${label} ${listing.name}` : undefined}
        data-plugin-install-action={inline ? undefined : ""}
        onClick={(event) => {
          if (installed) onManage(listing.artifact.id);
          else if (inline) onOpen(listing.slug, event.currentTarget);
          else onInstall(listing.slug, listing.artifact);
        }}
      >
        {label}
      </Button>
    );
  };

  const catalogTitle = category
    ? pluginCategoryLabel(category)
    : publisherCatalogName;
  const catalogHeader = browseControls ?? (
    <InlineHeader size="large" level={2} title={catalogTitle} />
  );
  if (slug && data.listings)
    return (
      <div className="grid gap-4">
        {!product && (
          <div>
            <Button variant="subtle" onClick={() => onOpen(null)}>
              Back to {publisherCatalogName}
            </Button>
          </div>
        )}
        {item ? (
          <PublisherPluginOverview
            key={item.slug}
            listing={item}
            bundled={bundledIds.has(item.artifact.id)}
            action={productAction ?? pluginAction(item)}
          />
        ) : (
          <p role="status">This listing is absent from the current catalog.</p>
        )}
      </div>
    );

  const search = query.trim();
  const matchesSearch = publisherSearchMatcher(search);
  const categoryOf = (item: PublisherMarketplaceListing) =>
    item.category || "other";
  const availableCategories = new Set(listings.map(categoryOf));
  const excludedIds = new Set([
    ...excludeIds,
    ...leadingCards.map((card) => card.id),
  ]);
  const results = listings.filter((item) => {
    if (excludedIds.has(item.artifact.id)) return false;
    if (category && categoryOf(item) !== category) return false;
    return matchesSearch(item);
  });
  const cards = (items: PublisherMarketplaceListing[]) =>
    items.map((item) => ({
      product: item.slug,
      name: item.name,
      description: item.tagline,
      listing: item,
      installed: installedIds.has(item.artifact.id),
      showFallbackBadge: bundledIds.has(item.artifact.id),
      icon: (
        <PluginListingIcon
          logo={bundledIds.has(item.artifact.id) ? item.logo : undefined}
          fallback={
            bundledIds.has(item.artifact.id) ? (
              <PublisherCategoryIcon category={item.category} />
            ) : undefined
          }
        />
      ),
    }));
  const limit = onShowMore
    ? view === "cards"
      ? pluginCardPreviewSize
      : pluginPreviewSize
    : undefined;
  const visibleLeading = limit ? leadingCards.slice(0, limit) : leadingCards;
  const rows = (items: PublisherMarketplaceListing[]) => (
    <SettingsGroup layout="plain">
      {visibleLeading.map((card) => (
        <PluginListingRow
          key={card.product}
          title={card.name}
          metadata={
            card.metadata ??
            (card.listing
              ? listingMetadata(card.listing, installCounts)
              : undefined)
          }
          subtitle={card.description ?? ""}
          label={
            card.featured
              ? `View ${card.name} overview`
              : `View ${card.name} listing`
          }
          fallbackIcon={card.icon}
          trailing={card.installed ? <PluginInstalledBadge /> : undefined}
          onOpen={(event) => onOpenLeading?.(card.product, event.currentTarget)}
        />
      ))}
      {items.map((item) => {
        return (
          <PluginListingRow
            key={item.slug}
            title={item.name}
            marketplace={
              browseControls != null || onShowMore
                ? undefined
                : publisherCatalogName
            }
            subtitle={item.tagline}
            label={`View ${item.name} listing`}
            logo={bundledIds.has(item.artifact.id) ? item.logo : undefined}
            fallbackIcon={
              bundledIds.has(item.artifact.id) ? (
                <PublisherCategoryIcon category={categoryOf(item)} />
              ) : undefined
            }
            metadata={listingMetadata(item, installCounts)}
            onOpen={(event) => onOpen(item.slug, event.currentTarget)}
            action={(hovered) => pluginAction(item, true, hovered)}
          />
        );
      })}
    </SettingsGroup>
  );
  const categories = [
    ...pluginCategoryDefinitions.map(({ id }) => id),
    ...[...availableCategories]
      .filter(
        (id) =>
          id !== "other" &&
          !pluginCategoryDefinitions.some((category) => category.id === id),
      )
      .sort(),
    "other",
  ].filter((category) => availableCategories.has(category));
  if (browseOrder) {
    const count = (item: PublisherMarketplaceListing) =>
      browseOrder === "popularity"
        ? (installCounts?.get(item.artifact.id) ?? 0)
        : 0;
    results.sort(
      (a, b) =>
        count(b) - count(a) ||
        a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
  }
  if (category && excludeIds.length && data.listings && !results.length)
    return null;
  const visibleResults = limit
    ? results.slice(0, limit - visibleLeading.length)
    : results;
  const popularityUnavailable =
    browseOrder === "popularity" &&
    installCounts !== undefined &&
    !!data.listings &&
    !listings.some((listing) => installCounts.has(listing.artifact.id));
  return (
    <>
      {onBrowseCategory && !category && !search && categories.length > 0 && (
        <section aria-label="Categories">
          <ul
            className={
              view === "rows"
                ? shelfStyles.categoryList
                : shelfStyles.categoryGrid
            }
          >
            {categories.map((category) => {
              const TileIcon = pluginCategoryIcon(category);
              const previews = new Set<string>();
              for (const listing of listings) {
                if (categoryOf(listing) !== category) continue;
                const preview =
                  listing.artwork ?? listing.screenshots?.[0]?.url;
                if (preview) previews.add(preview);
                if (previews.size === 3) break;
              }
              const images = [...previews].map((url) => (
                <span key={url} className={shelfStyles.categoryPreview}>
                  <img
                    src={url}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={(event) => {
                      event.currentTarget.hidden = true;
                    }}
                  />
                </span>
              ));
              if (view === "rows") {
                return (
                  <li key={category}>
                    <button
                      type="button"
                      className={`${shelfStyles.card} ${shelfStyles.categoryRow} ${settingsStyles.publisherCategoryTile}`}
                      data-category={category}
                      onClick={() => onBrowseCategory(category)}
                    >
                      <TileIcon size={20} aria-hidden="true" />
                      <span className="text-body font-semibold">
                        {pluginCategoryLabel(category)}
                      </span>
                      {previews.size > 0 && (
                        <span
                          className={shelfStyles.rowPreviews}
                          aria-hidden="true"
                        >
                          {images}
                        </span>
                      )}
                      <CaretRightIcon size={16} aria-hidden="true" />
                    </button>
                  </li>
                );
              }
              return (
                <li key={category}>
                  <button
                    type="button"
                    className={`${shelfStyles.card} ${shelfStyles.categoryCard} ${settingsStyles.publisherCategoryTile}`}
                    data-category={category}
                    onClick={() => onBrowseCategory(category)}
                  >
                    <span
                      className={`${shelfStyles.categoryTitle} text-body-lg font-semibold`}
                    >
                      {pluginCategoryLabel(category)}
                    </span>
                    <span
                      className={shelfStyles.categoryVisual}
                      aria-hidden="true"
                    >
                      <TileIcon
                        className={shelfStyles.categoryBadge}
                        size={20}
                      />
                      {images}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {renderShelves?.()}
      <section
        aria-label={browseControls === false ? undefined : catalogTitle}
        className={
          onShowMore ? shelfStyles.section : "flex min-w-0 flex-col gap-3"
        }
        data-preview={(view === "cards" && !!onShowMore) || undefined}
      >
        {onShowMore ? (
          <PluginShelfHeading
            title={publisherCatalogName}
            count={leadingCards.length + results.length}
            onShowMore={onShowMore}
          />
        ) : (
          catalogHeader
        )}
        {!data.listings && (
          <>
            <p role="status">
              {unavailable
                ? "Couldn’t load this catalog. Check your connection and try again."
                : "Loading plugins…"}
            </p>
            {unavailable && <Button onClick={retryCatalog}>Retry</Button>}
          </>
        )}
        {popularityUnavailable && (
          <p role="status" className="text-caption text-secondary">
            Install counts unavailable. Showing alphabetical order.
          </p>
        )}
        {!results.length && !leadingCards.length ? (
          data.listings && (
            <p role="status">No plugins match in this catalog.</p>
          )
        ) : view === "cards" ? (
          <PluginCards
            installCounts={installCounts}
            cards={[...visibleLeading, ...cards(visibleResults)]}
            onOpen={(product, trigger) => {
              if (leadingCards.some((card) => card.product === product)) {
                onOpenLeading?.(product, trigger);
              } else {
                onOpen(product, trigger);
              }
            }}
          />
        ) : (
          rows(visibleResults)
        )}
      </section>
    </>
  );
}
