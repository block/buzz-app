import {
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type MouseEvent,
  type ReactNode,
} from "react";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { i18n } from "../localization/service";
import { PuzzleIcon } from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { Badge } from "../../shared/design-system/ui/Badge";
import { ChoiceRow } from "../../shared/design-system/ui/ChoiceRow";
import { PREVIEW_REST_MS } from "../../shared/design-system/ui/hoverIntent";
import { listingImageUrl } from "./media-url";
import { pluginMediaImages, type PluginMediaSource } from "./PluginMedia";
import styles from "./PluginListingRow.module.css";

export function PluginListingIcon({
  logo: source,
  fallback,
}: {
  logo?: string | undefined;
  fallback?: ReactNode;
}) {
  const logo = listingImageUrl(source);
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

function RowThumbnails({ media }: { media: PluginMediaSource }) {
  const [failed, setFailed] = useState<string[]>([]);
  const images = pluginMediaImages(media, true)
    .filter((url) => !failed.includes(url))
    .slice(0, 4);
  if (!images.length) return null;
  return (
    <span className={styles.thumbnails} aria-hidden="true">
      {images.map((url) => (
        <img
          key={url}
          src={url}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed((previous) => [...previous, url])}
        />
      ))}
    </span>
  );
}

function PluginRowContent({
  title,
  titleAccessory,
  subtitle,
  metadata,
  icon,
  trailing,
}: {
  title: ReactNode;
  titleAccessory?: ReactNode;
  subtitle?: string | undefined;
  metadata?: readonly string[] | undefined;
  icon: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <ChoiceRow
      responsive
      leading={<span className={styles.leading}>{icon}</span>}
      label={
        <span className={`${styles.title} text-label-sm font-bold`}>
          <span>{title}</span>
          {titleAccessory}
        </span>
      }
      description={
        (subtitle || !!metadata?.length) && (
          <span>
            {subtitle && (
              <span className="block w-fit max-w-full truncate">
                {subtitle}
              </span>
            )}
            {!!metadata?.length && (
              <span className="flex w-fit flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-caption text-metadata">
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

/** The row action's resting label and the button's accessible name, both
 * host copy around the plugin name. */
const rowActionLabels: Record<
  "Install" | "Update" | "Manage",
  MessageDescriptor
> = {
  Install: msg`Install`,
  Update: msg`Update`,
  Manage: msg`Manage`,
};

const rowActionAriaLabels: Record<
  "Install" | "Update" | "Manage",
  (name: string) => string
> = {
  Install: (name: string) => i18n._(msg`Install ${name}`.id, { name }),
  Update: (name: string) => i18n._(msg`Update ${name}`.id, { name }),
  Manage: (name: string) => i18n._(msg`Manage ${name}`.id, { name }),
};

export function pluginRowAction(
  label: "Install" | "Update" | "Manage",
  name: string,
  onClick: (event: MouseEvent<HTMLButtonElement>) => void,
  disabled = false,
) {
  return (hovered: boolean) => (
    <Button
      size="sm"
      variant={hovered ? "prominent" : "subtle"}
      aria-label={rowActionAriaLabels[label](name)}
      disabled={disabled}
      onClick={onClick}
    >
      {i18n._(rowActionLabels[label])}
    </Button>
  );
}

export function PluginListingRow({
  title,
  titleAccessory,
  buttonProps,
  subtitle,
  logo,
  previewMedia,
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
  titleAccessory?: ReactNode;
  buttonProps?: Pick<
    ComponentPropsWithRef<"button">,
    "ref" | "aria-controls" | "aria-expanded" | "aria-description"
  > & {
    "data-plugin-id"?: string;
    "data-enabled"?: boolean;
  };
  subtitle?: string | undefined;
  logo?: string | undefined;
  previewMedia?: PluginMediaSource | undefined;
  fallbackIcon?: ReactNode;
  label: string;
  description?: string | undefined;
  marketplace?: string | undefined;
  metadata?: readonly string[] | undefined;
  trailing?: ReactNode;
  action?: ReactNode | ((hovered: boolean) => ReactNode);
  onOpen(event: MouseEvent<HTMLButtonElement>): void;
}) {
  const [hovered, setHovered] = useState(false);
  const [resting, setResting] = useState(false);
  const [focused, setFocused] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function waitForRest() {
    if (!previewMedia || resting) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setResting(true), PREVIEW_REST_MS);
  }
  function leaveRow() {
    window.clearTimeout(timer.current);
    setResting(false);
    setHovered(false);
  }
  const control = typeof action === "function" ? action(hovered) : action;
  return (
    <article
      className={styles.row}
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") return;
        if (typeof action === "function") setHovered(true);
        waitForRest();
      }}
      onPointerMove={(event) => {
        if (event.pointerType === "mouse") waitForRest();
      }}
      onPointerLeave={leaveRow}
      onPointerCancel={leaveRow}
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
        {...buttonProps}
        onFocus={(event) =>
          setFocused(event.currentTarget.matches(":focus-visible"))
        }
        onBlur={() => setFocused(false)}
        onClick={onOpen}
      >
        <PluginRowContent
          title={title}
          titleAccessory={
            titleAccessory ?? (marketplace && <Badge>{marketplace}</Badge>)
          }
          subtitle={subtitle}
          metadata={metadata}
          icon={<PluginListingIcon logo={logo} fallback={fallbackIcon} />}
          trailing={trailing}
        />
        {(focused || resting) && previewMedia && (
          <RowThumbnails media={previewMedia} />
        )}
      </button>
      {control && <div className={styles.action}>{control}</div>}
    </article>
  );
}
