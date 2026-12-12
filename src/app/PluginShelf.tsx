import type { ReactNode } from "react";
import type { PublisherMarketplaceListing } from "../features/marketplace/publisher-catalog";
import {
  CaretRightIcon,
  CheckIcon,
  StarFilledIcon,
} from "../shared/design-system/icons";
import { PluginListingRow } from "../features/marketplace/PluginListingRow";
import { SettingsGroup } from "../shared/design-system/ui/SettingsGroup";
import { CountBadge } from "../shared/design-system/ui/CountBadge";
import { Badge } from "../shared/design-system/ui/Badge";
import { InlineHeader } from "../shared/design-system/ui/Header";
import { pluginCategoryLabel } from "./plugin-categories";
import styles from "./PluginShelf.module.css";

export type PluginCard = {
  product: string;
  name: string;
  description?: string | undefined;
  listing?: PublisherMarketplaceListing | undefined;
  icon: ReactNode;
  artwork?: string | undefined;
  label?: string;
  metadata?: string[];
  titleAccessory?: ReactNode;
  featured?: boolean;
  installed?: boolean;
  updateAvailable?: boolean;
  showFallbackBadge?: boolean;
};

export function formatInstallCount(count: number | undefined) {
  return count === undefined
    ? undefined
    : `${count.toLocaleString()} ${count === 1 ? "install" : "installs"}`;
}

export function listingMetadata(
  listing: PublisherMarketplaceListing,
  counts?: ReadonlyMap<string, number>,
) {
  const installs = formatInstallCount(counts?.get(listing.artifact.id));
  return [
    pluginCategoryLabel(listing.category || "other"),
    ...(installs ? [installs] : []),
    ...(listing.owner ? [`By ${listing.owner}`] : []),
  ];
}

type PluginCardsProps = {
  installCounts?: ReadonlyMap<string, number> | undefined;
  cards: readonly PluginCard[];
  onOpen: (product: string, trigger: HTMLButtonElement) => void;
};

export const pluginPreviewSize = 5;

export const pluginCardPreviewSize = 6;

export function PluginShelfHeading({
  title,
  titleClassName,
  count,
  onShowMore,
}: {
  title: string;
  titleClassName?: string | undefined;
  count: number;
  onShowMore?: (() => void) | undefined;
}) {
  const label = <span className={titleClassName}>{title}</span>;
  return (
    <InlineHeader
      size="large"
      title={
        onShowMore ? (
          <button type="button" className={styles.heading} onClick={onShowMore}>
            {label}
            <CountBadge
              count={count}
              label={`${count.toLocaleString()} ${count === 1 ? "plugin" : "plugins"}`}
            />
            <CaretRightIcon
              className="ms-auto shrink-0"
              size={18}
              aria-hidden="true"
            />
          </button>
        ) : (
          label
        )
      }
    />
  );
}

export function PluginShelf({
  title,
  titleClassName,
  rows,
  hideHeading = false,
  onShowMore,
  ...props
}: PluginCardsProps & {
  title: string;
  titleClassName?: string | undefined;
  rows: boolean;
  hideHeading?: boolean;
  onShowMore?: (() => void) | undefined;
}) {
  if (!props.cards.length) return null;
  const cards = [...props.cards].sort(
    (a, b) =>
      Number(!!a.installed) - Number(!!b.installed) ||
      a.name.localeCompare(b.name, undefined, {
        sensitivity: "base",
        numeric: true,
      }),
  );
  const preview = onShowMore
    ? cards.slice(0, rows ? pluginPreviewSize : pluginCardPreviewSize)
    : cards;
  return (
    <section
      aria-label={title}
      className={styles.section}
      data-preview={(!rows && !!onShowMore) || undefined}
    >
      {!hideHeading && (
        <PluginShelfHeading
          title={title}
          titleClassName={titleClassName}
          count={cards.length}
          onShowMore={onShowMore}
        />
      )}
      {!rows ? (
        <PluginCards {...props} cards={preview} />
      ) : (
        <SettingsGroup layout="plain">
          {preview.map((card) => (
            <PluginListingRow
              key={card.product}
              title={card.name}
              subtitle={card.description ?? ""}
              label={card.label ?? `View ${card.name} overview`}
              fallbackIcon={card.icon}
              metadata={
                card.metadata ??
                (card.listing
                  ? listingMetadata(card.listing, props.installCounts)
                  : undefined)
              }
              trailing={
                card.updateAvailable ? (
                  <Badge>Update available</Badge>
                ) : card.installed ? (
                  <PluginInstalledBadge />
                ) : undefined
              }
              onOpen={(event) =>
                props.onOpen(card.product, event.currentTarget)
              }
            />
          ))}
        </SettingsGroup>
      )}
    </section>
  );
}

export function PluginCards({
  cards,
  installCounts,
  onOpen,
}: PluginCardsProps) {
  return (
    <ul className={styles.grid}>
      {cards.map(
        ({
          product,
          featured,
          name,
          description,
          listing,
          icon,
          installed,
          updateAvailable,
          showFallbackBadge,
          artwork: preview,
          label,
          titleAccessory,
        }) => {
          const installs =
            listing &&
            formatInstallCount(installCounts?.get(listing.artifact.id));
          const video = listing?.demo;
          const media = listing?.screenshots ?? [];
          const artwork = video
            ? listing?.artwork
            : (media[0]?.url ?? listing?.artwork ?? preview);
          return (
            <li key={product}>
              <button
                type="button"
                className={styles.card}
                aria-label={label ?? `View ${name} overview`}
                aria-haspopup="dialog"
                aria-description={
                  [
                    featured && "Featured",
                    updateAvailable
                      ? "Update available"
                      : installed
                        ? "Installed"
                        : installs,
                  ]
                    .filter(Boolean)
                    .join(", ") || undefined
                }
                onClick={(event) => onOpen(product, event.currentTarget)}
              >
                <PluginCardArtwork
                  featured={featured}
                  artwork={artwork}
                  installs={installs}
                  video={video}
                  icon={icon}
                  installed={installed}
                  updateAvailable={updateAvailable}
                  showFallbackBadge={showFallbackBadge}
                />
                <span className={styles.copy}>
                  <span className={styles.cardTitle}>
                    <span className="line-clamp-1 text-body font-semibold">
                      {name}
                    </span>
                    {titleAccessory}
                  </span>
                  {description && (
                    <span className="line-clamp-2 text-caption text-secondary">
                      {description}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        },
      )}
    </ul>
  );
}

function PluginCardArtwork({
  featured,
  artwork,
  installs,
  video,
  icon,
  installed,
  updateAvailable,
  showFallbackBadge,
}: {
  featured?: boolean | undefined;
  artwork?: string | undefined;
  installs?: string | undefined;
  video?: string | undefined;
  installed?: boolean | undefined;
  updateAvailable?: boolean | undefined;
  showFallbackBadge?: boolean | undefined;
  icon?: ReactNode;
}) {
  return (
    <span
      className={styles.media}
      aria-hidden="true"
      data-installed={installed || undefined}
      data-fallback-badge={showFallbackBadge || undefined}
    >
      <span className={styles.cover}>
        {artwork ? (
          <img
            key={artwork}
            src={artwork}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={(event) => {
              event.currentTarget.hidden = true;
            }}
          />
        ) : video ? (
          <video
            key={video}
            src={video}
            preload="metadata"
            muted
            playsInline
            onError={(event) => {
              event.currentTarget.hidden = true;
            }}
          />
        ) : null}
      </span>
      {icon && <span className={styles.icon}>{icon}</span>}
      {featured && (
        <span className={styles.bookmark}>
          <StarFilledIcon size={16} />
        </span>
      )}
      {(updateAvailable || installed || installs) && (
        <span className={styles.installBadge}>
          {updateAvailable ? (
            <Badge>Update available</Badge>
          ) : installed ? (
            <PluginInstalledBadge />
          ) : (
            <Badge>{installs}</Badge>
          )}
        </span>
      )}
    </span>
  );
}

export function PluginInstalledBadge() {
  return (
    <Badge>
      <span className="inline-flex items-center gap-1">
        <CheckIcon size={14} />
        Installed
      </span>
    </Badge>
  );
}
