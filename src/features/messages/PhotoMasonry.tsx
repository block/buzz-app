import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { masonry } from "./masonry";
import railStyles from "./LinkPreviews.module.css";
import styles from "./Messages.module.css";

type Box = Readonly<{ width: number; height: number; gap: number }>;
const unmeasured = { height: 0, gap: 0 };

/** The masonry box's size, measured before the first paint. Its height and
 * gap come from CSS, so a new layout is needed only when its width changes,
 * or its height with the text size. */
function useBox() {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box>();
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      const gap = Number.parseFloat(getComputedStyle(element).rowGap) || 0;
      setBox((last) =>
        last?.width === width && last.height === height
          ? last
          : { width, height, gap },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, box] as const;
}

type Placement = Readonly<{
  top: number;
  start: number;
  width: number;
  height: number;
}>;

/** Each laid-out tile's offset in the box, by its photo's index. */
function placements(layout: ReturnType<typeof masonry>, gap: number) {
  const placed = new Map<number, Placement>();
  let top = 0;
  for (const { indexes, widths, height } of layout.rows) {
    let start = 0;
    indexes.forEach((index, place) => {
      const width = widths[place] ?? 0;
      placed.set(index, { top, start, width, height });
      start += width + gap;
    });
    top += height + gap;
  }
  return placed;
}

/** A message's photos and videos in rows of a fixed-height box, laid out by
 * `masonry` from their tile ratios, so the box never changes height as they
 * load. The last tile shown is `covered` when some don't fit. It lays out
 * inside a media group, which names it. */
export function PhotoMasonry({
  ratios,
  tile,
}: {
  ratios: readonly number[];
  tile(index: number, covered: boolean): ReactNode;
}) {
  const [ref, box] = useBox();
  // In a box not laid out, such as in a hidden panel, there is no width to
  // fit: one row.
  const layout = masonry(ratios, box?.width || Infinity, box ?? unmeasured);
  const last = layout.rows.at(-1)?.indexes.at(-1);
  const placed = placements(layout, box?.gap ?? 0);
  // Tiles are the box's own children, placed by offset, and a photo once
  // shown stays mounted, hidden while it folds into "+N". A new layout then
  // never remounts a tile: focus, a playing video and the downloaded picture
  // survive a resize. Nothing mounts before the first measure, so a photo
  // that never shows is never fetched.
  const [kept, setKept] = useState<ReadonlySet<number>>(() => new Set());
  const shown = box ? new Set([...kept, ...placed.keys()]) : kept;
  if (shown.size > kept.size) setKept(shown);
  const mounted = [...shown]
    .filter((index) => index < ratios.length)
    .sort((a, b) => a - b);
  // A video that folds into "+N" stops: it would play on, heard but unseen.
  useEffect(() => {
    const folded = ref.current?.querySelectorAll<HTMLMediaElement>(
      "[data-masonry-tile][hidden] :is(video, audio)",
    );
    for (const media of folded ?? []) media.pause();
  });
  return (
    <div
      ref={ref}
      className={`${railStyles.rail} ${styles.masonry}`}
      style={
        {
          "--masonry-ratios": ratios.reduce((sum, ratio) => sum + ratio, 0),
          "--masonry-gaps": ratios.length - 1,
        } as CSSProperties
      }
      data-photo-masonry=""
    >
      {mounted.map((index) => {
        const placement = placed.get(index);
        return (
          <div
            key={index}
            className={styles.masonryTile}
            data-masonry-tile=""
            hidden={!placement}
            style={
              placement && {
                top: placement.top,
                insetInlineStart: placement.start,
                width: placement.width,
                height: placement.height,
              }
            }
          >
            {tile(index, !!layout.hidden && index === last)}
          </div>
        );
      })}
    </div>
  );
}
