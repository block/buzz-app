import {
  ArrowsOutIcon,
  CaretLeftIcon,
  CaretRightIcon,
  PlayFilledIcon,
} from "../shared/design-system/icons";
import { useRef, useState } from "react";
import type { PublisherMarketplaceListing } from "../features/marketplace/publisher-catalog";
import {
  ImageViewer,
  ImageViewerFrame,
} from "../features/messages/ImageViewer";
import { MediaReviewFrame } from "../features/messages/MediaReviewFrame";
import { useMediaCorners } from "../features/messages/use-media-corners";
import videoStyles from "../features/messages/VideoPlayer.module.css";
import { useMediaControls } from "../features/messages/use-media-controls";
import { VideoControls, VideoPlayer } from "../features/messages/VideoPlayer";
import { IconButton } from "../shared/design-system/ui/IconButton";
import styles from "./Settings.module.css";

type PluginMedia = Pick<
  PublisherMarketplaceListing,
  "name" | "demo" | "artwork" | "screenshots"
>;

export function MarketplaceMediaCarousel({
  listing,
  bundled = false,
}: {
  listing: PluginMedia;
  bundled?: boolean;
}) {
  const [index, setIndex] = useState(0);
  const screenshots = listing.screenshots ?? [];
  const videoCount = listing.demo ? 1 : 0;
  const count = videoCount + screenshots.length;
  if (!count) return <MarketplaceDemo listing={listing} bundled={bundled} />;

  const active = index % count;
  const screenshot = screenshots[active - videoCount];
  const title = screenshot
    ? screenshot.caption ||
      `${listing.name} screenshot ${active - videoCount + 1}`
    : undefined;
  const move = (offset: number) =>
    setIndex((current) => ((current % count) + offset + count) % count);
  return (
    <section
      aria-label={`${listing.name} media`}
      className={`grid min-w-0 gap-1 ${styles.publisherMediaCarousel}`}
    >
      <MarketplaceDemo
        key={screenshot?.url ?? listing.demo}
        listing={
          screenshot
            ? { ...listing, artwork: screenshot.url, demo: undefined }
            : listing
        }
        {...(title && { title })}
        caption={screenshot?.caption}
        bundled={bundled}
      />
      {count > 1 && (
        <div className="flex items-center justify-center gap-2">
          <IconButton
            size="compact"
            variant="ghost"
            aria-label="Previous media"
            icon={<CaretLeftIcon size={16} />}
            onClick={() => move(-1)}
          />
          <span className="text-caption text-secondary" aria-live="polite">
            {active + 1} / {count}
          </span>
          <IconButton
            size="compact"
            variant="ghost"
            aria-label="Next media"
            icon={<CaretRightIcon size={16} />}
            onClick={() => move(1)}
          />
        </div>
      )}
    </section>
  );
}

export function MarketplaceDemo({
  listing: { name, artwork, demo },
  compact = false,
  caption,
  bundled = false,
  title = `${name} demo`,
}: {
  listing: PluginMedia;
  caption?: string | undefined;
  bundled?: boolean;
  compact?: boolean;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [inlineFailed, setInlineFailed] = useState(false);
  const captionCorners = useMediaCorners();
  const inlineStage = useRef<HTMLDivElement>(null);
  const controlsIdle = useMediaControls(
    inlineStage,
    compact ? undefined : demo,
  );
  const inlineVideo = useRef<HTMLVideoElement>(null);
  const initialTime = useRef(0);
  const frame = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  if (compact ? !demo : !artwork && !demo) return null;

  const openViewer = () => {
    initialTime.current = inlineVideo.current?.currentTime ?? 0;
    inlineVideo.current?.pause();
    setFailed(false);
    setOpen(true);
  };

  return (
    <>
      {demo && !compact ? (
        <section
          ref={inlineStage}
          className={styles.pluginInlineDemo}
          data-controls-idle={controlsIdle || undefined}
          data-color-mode="dark"
          aria-label={title}
        >
          {inlineFailed ? (
            <a href={demo} target="_blank" rel="noreferrer">
              Open demo in browser
            </a>
          ) : (
            <>
              {/* biome-ignore lint/a11y/useMediaCaption: Catalog demo metadata has no caption track field. */}
              <video
                ref={inlineVideo}
                src={demo}
                poster={artwork}
                preload="metadata"
                playsInline
                onError={() => setInlineFailed(true)}
              />
              <VideoControls videoRef={inlineVideo} inline />
            </>
          )}
          <span className={styles.pluginInlineDemoExpand}>
            <IconButton
              ref={trigger}
              size="compact"
              variant="media"
              aria-label="Open video in media viewer"
              title="Open video in media viewer"
              icon={<ArrowsOutIcon size={16} />}
              onClick={openViewer}
            />
          </span>
        </section>
      ) : (
        <button
          ref={trigger}
          type="button"
          aria-label={demo ? `Play ${title}` : `Open ${title} image`}
          data-color-mode={caption ? "dark" : undefined}
          className={
            compact
              ? styles.pluginDemoThumbnail
              : `relative block w-full cursor-pointer overflow-hidden rounded-lg bg-transparent p-0 ${styles.pluginMediaImage}`
          }
          onClick={openViewer}
        >
          {compact ? (
            <>
              {artwork && (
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
              )}
              <span
                className="pointer-events-none absolute inset-0 grid place-items-center"
                aria-hidden="true"
              >
                <span className={styles.pluginDemoThumbnailPlay}>
                  <PlayFilledIcon size={14} />
                </span>
              </span>
            </>
          ) : (
            <>
              <img src={artwork} alt="" className="block w-full" />
              {caption && (
                <span
                  ref={captionCorners}
                  className={`${videoStyles.inlineOverlay} ${styles.publisherMediaCaption}`}
                  title={caption}
                  aria-hidden="true"
                >
                  <span className="truncate">{caption}</span>
                </span>
              )}
            </>
          )}
        </button>
      )}
      {open &&
        (demo ? (
          <MediaReviewFrame
            title={title}
            label="Demo viewer"
            isVideo
            video={video}
            frame={frame}
            origin={undefined}
            restoreFocus={trigger}
            close={() => setOpen(false)}
          >
            {failed ? (
              <a href={demo} target="_blank" rel="noreferrer">
                Open demo in browser
              </a>
            ) : (
              <VideoPlayer
                source={demo}
                poster={artwork}
                initialTime={initialTime.current}
                videoRef={video}
                onTime={() => {}}
                onError={() => setFailed(true)}
              />
            )}
          </MediaReviewFrame>
        ) : (
          artwork &&
          (bundled ? (
            <ImageViewerFrame
              url={artwork}
              source={artwork}
              name={title}
              onClose={() => setOpen(false)}
            />
          ) : (
            <ImageViewer
              src={artwork}
              name={title}
              media={(url) => url}
              onClose={() => setOpen(false)}
            />
          ))
        ))}
    </>
  );
}
