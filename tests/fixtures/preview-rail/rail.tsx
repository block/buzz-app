import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { resolveMatch } from "../../../src/plugins/contributions";
import { AttachmentView } from "../../../src/features/conversation/AttachmentView";
import { contributionKey } from "../../../src/features/conversation/ContributionBoundary";
import type {
  AttachmentRenderer,
  ContributionReader,
  LinkPreviewContent,
  LinkPreviewRenderer,
} from "../../../src/features/conversation/contracts";
import type { Attachment } from "../../../src/features/relay/contracts";
import { AudioAttachment } from "../../../src/features/messages/AudioAttachment";
import { FileAttachment } from "../../../src/features/messages/FileAttachment";
import { previewCards } from "../../../src/features/messages/preview-links";
import { VoiceNoteCard } from "../../../src/bundled/voice-notes/VoiceNoteCard";
import { ScrollRow } from "../../../src/shared/design-system/ui/ScrollRow";
import { IconButton } from "../../../src/shared/design-system/ui/IconButton";
import {
  ArrowsOutIcon,
  PlayFilledIcon,
  XIcon,
} from "../../../src/shared/design-system/icons";
import { Button } from "../../../src/shared/design-system/ui/Button";

/**
 * Prototype of a core preview rail: one ScrollRow per message holding its
 * attachments, then its link cards. Large when every item is media, small
 * otherwise. Not product code; it reuses product pieces where they exist.
 */

export type RailSize = "small" | "large";
const isMedia = (a: Attachment) => a.kind === "image" || a.kind === "video";

/** Decided from what the message names, never from what loads, so the size
 * cannot flip after the first frame. */
export function railSize(
  attachments: readonly Attachment[],
  links: number,
): RailSize {
  return links === 0 && attachments.length > 0 && attachments.every(isMedia)
    ? "large"
    : "small";
}

/** The sender's shape, held between 9:16 and 21:9 like a tiled row. */
function ratio(a: Attachment) {
  const { width, height } = a.dimensions ?? {};
  const shape = width && height ? width / height : 1;
  return Math.min(21 / 9, Math.max(9 / 16, shape));
}

export type Slots = "fixed" | "declared" | "animate" | "grow";

/** A plugin's registration may ask for the large rail. Known before anything
 * renders, so the rail is drawn at that size from the first frame. */
const wantsLarge = (entry: unknown) =>
  (entry as { size?: RailSize } | undefined)?.size === "large";

export function MessageRail({
  content,
  attachments,
  messageId,
  renderers,
  linkPreviews,
  media,
  onOpenMedia,
  onOpenLink,
  onRemove,
  slots,
  size: fixedSize,
}: {
  content: string;
  attachments: readonly Attachment[];
  /** Absent in the composer. */
  messageId?: string | undefined;
  renderers: ContributionReader<AttachmentRenderer>;
  linkPreviews: ContributionReader<LinkPreviewRenderer>;
  media(url: string): string | undefined;
  onOpenMedia(items: readonly Attachment[], index: number): void;
  onOpenLink(url: string): boolean;
  onRemove?: ((url: string) => void) | undefined;
  slots: Slots;
  /** The composer keeps one size whatever it holds. */
  size?: RailSize | undefined;
}) {
  const attachmentEntries = useSyncExternalStore(
    renderers.subscribe,
    renderers.snapshot,
    renderers.snapshot,
  );
  const linkEntries = useSyncExternalStore(
    linkPreviews.subscribe,
    linkPreviews.snapshot,
    linkPreviews.snapshot,
  );
  // Grows once, never shrinks back: a video started inline, or (animate)
  // a card that turned out taller than the small rail.
  const [promoted, setPromoted] = useState(false);
  const promote = useCallback(() => setPromoted(true), []);
  const links = previewCards(
    content,
    attachments.map((a) => a.url),
  );
  if (!attachments.length && !links.length) return null;
  const declared =
    slots === "declared" &&
    (attachments.some(
      (a) => !isMedia(a) && wantsLarge(resolveMatch(attachmentEntries, a)),
    ) ||
      links.some((link) => wantsLarge(resolveMatch(linkEntries, link.url))));
  const size: RailSize =
    fixedSize ??
    (promoted || declared ? "large" : railSize(attachments, links.length));
  const canGrow = !fixedSize && slots === "animate" && size === "small";
  const gallery = attachments.filter(isMedia);
  return (
    <ScrollRow
      className="rail"
      data-size={size}
      data-slots={slots}
      role="group"
      aria-label="Attachments and link previews"
    >
      {attachments.map((attachment) => {
        const source = media(attachment.url);
        const remove = onRemove && (
          <span className="rail-remove">
            <IconButton
              variant="media"
              size="xs"
              aria-label={`Remove ${attachment.name ?? "attachment"}`}
              icon={<XIcon />}
              onClick={() => onRemove(attachment.url)}
            />
          </span>
        );
        if (isMedia(attachment)) {
          const index = gallery.indexOf(attachment);
          const review = () => onOpenMedia(gallery, index);
          return (
            <div
              key={attachment.url}
              className="rail-item rail-media"
              style={{ "--ratio": ratio(attachment) } as React.CSSProperties}
            >
              {attachment.kind === "video" && !fixedSize ? (
                <VideoTile
                  source={source}
                  size={size}
                  label={`Play video ${index + 1} of ${gallery.length}`}
                  onStart={promote}
                  onReview={review}
                />
              ) : (
                <button
                  type="button"
                  className="rail-tile"
                  aria-label={`Open ${attachment.kind} ${index + 1} of ${gallery.length} in Media Review`}
                  onClick={review}
                >
                  {attachment.kind === "video" ? (
                    <>
                      <video src={`${source}#t=0.1`} muted preload="metadata" />
                      <span className="rail-play" aria-hidden="true">
                        <PlayFilledIcon size={size === "large" ? 20 : 14} />
                      </span>
                    </>
                  ) : (
                    <img src={source} alt="" />
                  )}
                </button>
              )}
              {remove}
            </div>
          );
        }
        if (attachment.kind === "audio" && source)
          return (
            <Slot key={attachment.url} className="rail-item rail-card">
              {attachment.voiceNote ? (
                <VoiceNoteCard
                  source={source}
                  duration={attachment.duration ?? 0}
                  waveform={attachment.waveform ?? []}
                  {...(onRemove
                    ? { onRemove: () => onRemove(attachment.url) }
                    : {})}
                />
              ) : (
                <AudioAttachment attachment={attachment} source={source} />
              )}
              {attachment.voiceNote ? null : remove}
            </Slot>
          );
        const plugin = !!resolveMatch(attachmentEntries, attachment);
        return (
          <Slot
            key={attachment.url}
            className="rail-item rail-card"
            data-plugin={plugin || undefined}
            onOverflow={canGrow ? promote : undefined}
          >
            <AttachmentView
              registry={renderers}
              attachment={attachment}
              source={source ?? attachment.url}
              placement={messageId === undefined ? "composer" : "message"}
              FileCard={FileAttachment}
              fallback={
                <FileAttachment
                  attachment={attachment}
                  source={source}
                  onOpenLink={onOpenLink}
                />
              }
            />
            {remove}
          </Slot>
        );
      })}
      <LinkCards
        links={links.map((link) => link.url)}
        registry={linkPreviews}
        messageId={messageId}
        onOpenLink={onOpenLink}
        onOverflow={canGrow ? promote : undefined}
      />
    </ScrollRow>
  );
}

/** Plays where it sits; the rail grows to large when it starts. */
function VideoTile({
  source,
  size,
  label,
  onStart,
  onReview,
}: {
  source: string | undefined;
  size: RailSize;
  label: string;
  onStart(): void;
  onReview(): void;
}) {
  const [started, setStarted] = useState(false);
  if (!started)
    return (
      <button
        type="button"
        className="rail-tile"
        aria-label={label}
        onClick={() => {
          setStarted(true);
          onStart();
        }}
      >
        <video src={`${source}#t=0.1`} muted preload="metadata" />
        <span className="rail-play" aria-hidden="true">
          <PlayFilledIcon size={size === "large" ? 20 : 14} />
        </span>
      </button>
    );
  return (
    <span className="rail-tile">
      {/* biome-ignore lint/a11y/useMediaCaption: a local fixture clip with no speech. */}
      <video src={source} controls autoPlay playsInline />
      <span className="rail-review">
        <IconButton
          variant="media"
          size="xs"
          aria-label="Open in Media Review"
          icon={<ArrowsOutIcon />}
          onClick={onReview}
        />
      </span>
    </span>
  );
}

/** A card's slot. Its height belongs to the rail; content that doesn't fit
 * either grows the rail once (`onOverflow`) or offers Show more, which lets
 * the person grow this one slot. */
function Slot({
  className,
  onOverflow,
  children,
  ...rest
}: {
  className: string;
  onOverflow?: (() => void) | undefined;
  children: ReactNode;
  hidden?: boolean;
  "data-plugin"?: boolean | undefined;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const element = slot.current;
    if (!element) return;
    const check = () => {
      const overflows = element.scrollHeight > element.clientHeight + 1;
      setOver(overflows);
      if (overflows) onOverflow?.();
    };
    check();
    const resized = new ResizeObserver(check);
    resized.observe(element);
    const changed = new MutationObserver(check);
    changed.observe(element, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    element.addEventListener("transitionend", check);
    return () => {
      resized.disconnect();
      changed.disconnect();
      element.removeEventListener("transitionend", check);
    };
  }, [onOverflow]);
  return (
    <div
      ref={slot}
      className={className}
      data-open={open || undefined}
      {...rest}
    >
      {children}
      {over && !open && !onOverflow && (
        <span className="rail-more">
          <Button size="sm" variant="glass" onClick={() => setOpen(true)}>
            Show more
          </Button>
        </span>
      )}
    </div>
  );
}

/** The link cards, with #5099's rule: hide empty cards beside one that found
 * something, and keep only the first when all are empty. */
function LinkCards({
  links,
  registry,
  messageId,
  onOpenLink,
  onOverflow,
}: {
  links: readonly string[];
  registry: ContributionReader<LinkPreviewRenderer>;
  messageId: string | undefined;
  onOpenLink(url: string): boolean;
  onOverflow: (() => void) | undefined;
}) {
  const renderers = useSyncExternalStore(
    registry.subscribe,
    registry.snapshot,
    registry.snapshot,
  );
  const [contents, setContents] = useState<
    ReadonlyMap<string, LinkPreviewContent>
  >(() => new Map());
  const reporters = useRef(
    new Map<string, (content: LinkPreviewContent) => void>(),
  );
  const reporter = (id: string) => {
    let report = reporters.current.get(id);
    if (!report) {
      report = (content) =>
        setContents((all) =>
          all.get(id) === content ? all : new Map(all).set(id, content),
        );
      reporters.current.set(id, report);
    }
    return report;
  };
  const cards = links.flatMap((url) => {
    const renderer = resolveMatch(renderers, url);
    return renderer && (messageId !== undefined || renderer.drafts)
      ? [{ url, renderer, id: `${contributionKey(renderer)}:${url}` }]
      : [];
  });
  const shown = cards.map(({ id }) => contents.get(id) ?? "found");
  const found = shown.includes("found");
  const firstEmpty = cards[shown.indexOf("empty")]?.id;
  return cards.map(({ url, renderer, id }, index) => {
    const Preview = renderer.component;
    const hidden = shown[index] === "empty" && (found || id !== firstEmpty);
    return (
      <Slot
        key={id}
        className="rail-item rail-link"
        hidden={hidden}
        data-plugin={renderer.pluginId !== "buzz.web-previews" || undefined}
        onOverflow={onOverflow}
      >
        <Preview
          url={url}
          messageId={messageId as string}
          open={() => onOpenLink(url)}
          report={reporter(id)}
        />
      </Slot>
    );
  });
}
