import {
  type CSSProperties,
  type ReactNode,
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
  // Until measured, and in a box not laid out such as in a hidden panel,
  // there is no width to fit: one row, which the first measure replaces
  // before it paints.
  const layout = masonry(ratios, box?.width || Infinity, box ?? unmeasured);
  const last = layout.rows.at(-1)?.indexes.at(-1);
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
      {layout.rows.map((row) => (
        <div
          key={row.indexes[0]}
          className={styles.masonryRow}
          style={{ height: row.height }}
        >
          {row.indexes.map((index, place) => (
            <div
              key={index}
              className={styles.masonryTile}
              data-masonry-tile=""
              style={{ width: row.widths[place] }}
            >
              {tile(index, !!layout.hidden && index === last)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
