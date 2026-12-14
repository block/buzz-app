import "../styles/avatar-shape.css";
import "../styles/avatar-status.css";
import { Avatar as BaseAvatar } from "@base-ui/react/avatar";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
  type ComponentProps,
} from "react";
import { useReadyImage } from "../useReadyImage";
import { oneOf, pluginProps, str } from "../plugin-props";

/** The host may supply artwork for recognized sources; unknown images keep normal loading. */
export const AvatarArtworkContext = createContext<
  ((src: string) => ReactNode) | null
>(null);

type AvatarSize =
  | "tiny"
  | "compact"
  | "small"
  | "default"
  | "large"
  | "xlarge"
  | "fill";

function AvatarArtwork({
  src,
  fallback,
  loading,
  foreground = false,
}: {
  src: string;
  fallback: ReactNode;
  loading: "eager" | "lazy" | undefined;
  foreground?: boolean;
}) {
  const { status, failing, image } = useReadyImage(src, loading);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (status !== "loading" || foreground) return;
    const timer = window.setTimeout(() => setLate(true), 150);
    return () => window.clearTimeout(timer);
  }, [status, foreground]);
  // data-avatar-fallback: see `.buzz-avatar:has(> [data-avatar-fallback])`.
  const initial = (
    <span aria-hidden="true" data-avatar-fallback="">
      {fallback}
    </span>
  );
  if (status === "failed") return foreground ? null : initial;
  return (
    <>
      <img
        {...image}
        data-avatar-foreground={foreground || undefined}
        data-loaded={status === "loaded" ? "true" : undefined}
        alt=""
        referrerPolicy="no-referrer"
      />
      {status === "loading" && !foreground && (failing || late)
        ? initial
        : null}
    </>
  );
}

export function Avatar({
  src,
  fallbackSrc,
  alt,
  fallback,
  fallbackContent,
  fallbackSurface = "subtle",
  artworkSurface = "subtle",
  size = "default",
  shape = "circle",
  statusBadge,
  statusBadgeSize = "default",
  loading,
}: {
  src?: string | null | undefined;
  /** Keep this still image mounted while alternate artwork loads or fails. */
  fallbackSrc?: string | undefined;
  alt: string;
  fallback: string;
  fallbackContent?: ReactNode;
  /** Neutral monograms, a stable categorical fill for a channel's identity,
   * or a quiet accent fill for an identity drawn as an icon. */
  fallbackSurface?:
    | "subtle"
    | "panel"
    | "accent"
    | "categorical-purple"
    | "categorical-blue"
    | "categorical-green"
    | "categorical-amber";
  /** Let cutout artwork reveal the surface behind it while fallbacks stay filled. */
  artworkSurface?: "subtle" | "transparent";
  size?: AvatarSize;
  shape?: "circle" | "squircle";
  statusBadge?: "online" | "away" | "offline" | undefined;
  /** `small` keeps presence quiet where another mark, such as an unread count, leads. */
  statusBadgeSize?: "default" | "small";
  /** Immediate visible editors may bypass lazy scheduling, never image readiness. */
  loading?: "eager" | "lazy";
}) {
  const renderArtwork = useContext(AvatarArtworkContext);
  const artwork = src ? renderArtwork?.(src) : undefined;
  const initial = Array.from(fallback.trim())[0]?.toUpperCase() || "?";
  const content = fallbackContent ?? initial;
  const hasStill = !!src && !!fallbackSrc && fallbackSrc !== src;
  return (
    <span
      className="buzz-avatar-status"
      data-size={size}
      data-shape={shape}
      data-status={statusBadge}
      data-status-size={
        statusBadge && statusBadgeSize !== "default"
          ? statusBadgeSize
          : undefined
      }
    >
      <BaseAvatar.Root
        data-buzz-ui=""
        className="buzz-avatar"
        data-size={size}
        data-avatar-shape={shape}
        data-fallback-surface={fallbackSurface}
        data-artwork-surface={artworkSurface}
        role={alt ? "img" : undefined}
        aria-label={
          alt ? `${alt}${statusBadge ? `, ${statusBadge}` : ""}` : undefined
        }
        aria-hidden={!alt || undefined}
      >
        {artwork ?? (
          <>
            {hasStill && (
              <AvatarArtwork
                key={fallbackSrc}
                src={fallbackSrc}
                fallback={content}
                loading={loading}
              />
            )}
            {src ? (
              <AvatarArtwork
                key={src}
                src={src}
                fallback={content}
                loading={loading}
                foreground={hasStill}
              />
            ) : (
              // data-avatar-fallback: see `.buzz-avatar:has(> [data-avatar-fallback])`.
              <span aria-hidden="true" data-avatar-fallback="">
                {content}
              </span>
            )}
          </>
        )}
      </BaseAvatar.Root>
      {statusBadge && (
        <span className="buzz-avatar-status-dot" aria-hidden="true" />
      )}
    </span>
  );
}

export const plugin = pluginProps<ComponentProps<typeof Avatar>>()({
  src: str,
  alt: str.or(""),
  fallback: str.from("fallback", "alt").or(""),
  size: oneOf("tiny", "compact", "small", "default", "large", "fill").or(
    "default",
  ),
  shape: oneOf("circle", "squircle").or("circle"),
  fallbackSurface: oneOf(
    "subtle",
    "panel",
    "accent",
    "categorical-purple",
    "categorical-blue",
    "categorical-green",
    "categorical-amber",
  )
    .from("surface")
    .or("subtle"),
  statusBadge: oneOf("online", "away", "offline").from("status"),
  statusBadgeSize: oneOf("default", "small").from("statusSize").or("default"),
});
