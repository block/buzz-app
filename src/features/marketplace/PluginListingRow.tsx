import { useState, type MouseEvent, type ReactNode } from "react";
import { PuzzleIcon } from "../../shared/design-system/icons";
import { Badge } from "../../shared/design-system/ui/Badge";
import { ChoiceRow } from "../../shared/design-system/ui/ChoiceRow";
import styles from "./PluginListingRow.module.css";

export function PluginListingIcon({
  logo,
  fallback,
}: {
  logo?: string | undefined;
  fallback?: ReactNode;
}) {
  return (
    <span className={styles.icon} aria-hidden="true">
      {fallback ?? <PuzzleIcon size={20} />}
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

export function PluginRowContent({
  title,
  titleAccessory,
  subtitle,
  subtitleId,
  metadata,
  icon,
  trailing,
}: {
  title: ReactNode;
  titleAccessory?: ReactNode;
  subtitle?: string | undefined;
  subtitleId?: string;
  metadata?: readonly string[] | undefined;
  icon: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <ChoiceRow
      leading={<span className={styles.leading}>{icon}</span>}
      label={
        <span className={`${styles.title} text-label-sm font-bold`}>
          <span>{title}</span>
          {titleAccessory}
        </span>
      }
      description={
        (subtitle || !!metadata?.length) && (
          <span id={subtitleId}>
            {subtitle && <span className="block truncate">{subtitle}</span>}
            {!!metadata?.length && (
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-caption text-metadata">
                {metadata.map((value) => (
                  <span key={value}>{value}</span>
                ))}
              </span>
            )}
          </span>
        )
      }
      trailing={trailing}
    />
  );
}

export function PluginListingRow({
  title,
  subtitle,
  logo,
  fallbackIcon,
  label,
  description,
  marketplace,
  metadata,
  trailing,
  action,
  onOpen,
}: {
  title: ReactNode;
  subtitle: string;
  logo?: string | undefined;
  fallbackIcon?: ReactNode;
  label: string;
  description?: string | undefined;
  marketplace?: string | undefined;
  metadata?: readonly string[] | undefined;
  trailing?: ReactNode;
  action?: ((hovered: boolean) => ReactNode) | undefined;
  onOpen(event: MouseEvent<HTMLButtonElement>): void;
}) {
  const [hovered, setHovered] = useState(false);
  const control = action?.(hovered);
  return (
    <div
      className={styles.row}
      onPointerEnter={(event) => {
        if (action && event.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      onPointerCancel={() => setHovered(false)}
    >
      <button
        type="button"
        className={styles.open}
        aria-label={label}
        aria-description={
          [description || subtitle, ...(metadata ?? []), marketplace]
            .filter(Boolean)
            .join(". ") || undefined
        }
        onClick={onOpen}
      >
        <PluginRowContent
          title={title}
          titleAccessory={marketplace && <Badge>{marketplace}</Badge>}
          subtitle={subtitle}
          metadata={metadata}
          icon={<PluginListingIcon logo={logo} fallback={fallbackIcon} />}
          trailing={trailing}
        />
      </button>
      {control && <div className={styles.action}>{control}</div>}
    </div>
  );
}
