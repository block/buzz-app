import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useStageChanges } from "./use-stage-changes";

/** Long edges of the relay's medium and large variants. A variant of any other
 * size is the original's own bytes: smaller because a relay never upscales,
 * larger when the original is served in its place. */
const VARIANT_EDGES = [1280, 2560];

/** The image on stage: the files it can draw, smallest first (medium, large,
 * original), and the original's size as its sender published it. */
type StagedImage = {
  levels: readonly string[];
  dimensions?: Readonly<{ width: number; height: number }> | undefined;
};

type Detail = {
  key: string;
  /** Index into the levels of the file on stage. */
  shown: number;
  /** The file on stage is drawn upscaled at fit. */
  upscaled: boolean;
  /** The file on stage is already the original's pixels; unknown until it
   * has loaded and been measured. */
  complete?: boolean | undefined;
  /** The level drawn before the one on stage, to return to if the original
   * fails to load on stage. */
  fallback?: number;
  /** The original failed to load, so the stage keeps the file it has, or
   * reports the image unavailable when there is none. */
  failed: boolean;
  /** The zoom still belongs to the previous image: the viewport resets it
   * to fit only after the render that changes the image. */
  inherited: boolean;
};

/**
 * Which file the gallery stage draws from `staged.levels`. It opens on medium,
 * which the timeline has already loaded and cached, moves to large when the
 * fitted stage draws medium upscaled, and to the original once zoomed past
 * fit. It never steps past the first file that holds every pixel the sender's
 * size says the original has, since a larger one adds nothing. The stage keeps
 * drawing the last file until the next has loaded, and it steps back down only
 * when the original fails to load.
 */
export function useImageDetail(
  image: RefObject<HTMLImageElement | null>,
  stage: RefObject<HTMLDivElement | null>,
  { levels, dimensions }: StagedImage,
  zoom: number,
) {
  const key = levels.join("\n");
  const last = levels.length - 1;
  const [detail, setDetail] = useState(() => fresh(key, zoom));
  const opened = forImage(detail, key, zoom);
  const zoomed = zoom > 1 && !opened.inherited;
  const target = targetLevel(opened, zoomed, last, dimensions);
  // The original, and any file a zoom asks for, goes straight onto the stage:
  // browsers keep drawing the current file until a new src has loaded, a
  // separate preload would download a file too big for the desktop media cache
  // twice, and only a file on stage falls back when it fails.
  const current =
    (zoomed || target === last) && opened.shown < target
      ? {
          ...opened,
          shown: target,
          upscaled: false,
          complete: undefined,
          fallback: opened.shown,
        }
      : opened;
  if (detail !== current) setDetail(current);
  usePreload(target > current.shown ? levels[target] : undefined, () =>
    setDetail((value) =>
      value.key === key && value.shown < target
        ? {
            ...value,
            shown: target,
            upscaled: false,
            complete: undefined,
            fallback: value.shown,
          }
        : value,
    ),
  );
  // Called when the file on stage loads: measures it against the stage.
  const inspect = useCallback(() => {
    const element = image.current;
    const bounds = stage.current?.getBoundingClientRect();
    if (!element || !bounds) return;
    setDetail((value) =>
      value.key === key && value.shown < last
        ? measured(value, element, bounds)
        : value,
    );
  }, [image, stage, key, last]);
  // Called when the file on stage fails to load. Returns whether the stage
  // has another file to try: a variant tries the original once, and the
  // original goes back to the variant it replaced.
  const fail = useCallback(() => {
    if (current.failed) return false;
    if (current.shown < last) {
      setDetail({ ...current, shown: last, upscaled: false });
      return true;
    }
    if (current.fallback === undefined) return false;
    setDetail({ ...current, shown: current.fallback, failed: true });
    return true;
  }, [current, last]);
  useStageChanges(stage, inspect);
  return { shown: levels[current.shown], inspect, fail };
}

function fresh(key: string, zoom: number): Detail {
  return {
    key,
    shown: 0,
    upscaled: false,
    failed: false,
    inherited: zoom > 1,
  };
}

/** `detail` for the image `key`: fresh when the image changed, and no longer
 * inheriting the previous image's zoom once the viewport has reset. */
function forImage(detail: Detail, key: string, zoom: number): Detail {
  if (detail.key !== key) return fresh(key, zoom);
  return detail.inherited && zoom <= 1
    ? { ...detail, inherited: false }
    : detail;
}

/** Loads `url`, then calls `loaded`. A step that fails to load keeps the file
 * already on stage. */
function usePreload(url: string | undefined, loaded: () => void) {
  const callback = useRef(loaded);
  callback.current = loaded;
  useEffect(() => {
    if (!url || typeof Image === "undefined") return;
    let active = true;
    const loading = new Image();
    loading.decoding = "async";
    loading.referrerPolicy = "no-referrer";
    loading.src = url;
    loading.decode().then(
      () => active && callback.current(),
      () => undefined,
    );
    return () => {
      active = false;
      // Releases a load still in flight, such as large once zoom has moved
      // the stage on to the original. The browser cancels its request; the
      // desktop media handler may still finish a fetch it has started.
      loading.src = "";
    };
  }, [url]);
}

/** The level the stage should draw: the original past fit, large when medium
 * is drawn upscaled, never below the file already on stage, and never past
 * the first level that holds every pixel of an original of `dimensions`. */
function targetLevel(
  detail: Detail,
  zoomed: boolean,
  last: number,
  dimensions: StagedImage["dimensions"],
): number {
  // Until the file on stage is measured, it may already be the original.
  if (detail.complete !== false || detail.failed) return detail.shown;
  const wanted = zoomed ? last : detail.shown + Number(detail.upscaled);
  const edge = dimensions
    ? Math.max(dimensions.width, dimensions.height)
    : Infinity;
  const sharpest = VARIANT_EDGES.filter((variant) => variant < edge).length;
  return Math.max(detail.shown, Math.min(wanted, sharpest, last));
}

/** `detail` with the file on stage measured against `bounds`. */
function measured(
  detail: Detail,
  element: HTMLImageElement,
  bounds: DOMRect,
): Detail {
  const { naturalWidth: width, naturalHeight: height } = element;
  if (!width || !height) return detail;
  const fit = Math.min(bounds.width / width, bounds.height / height);
  const complete = Math.max(width, height) !== VARIANT_EDGES[detail.shown];
  // At fit only medium steps up; large covers a fitted stage.
  const upscaled =
    detail.shown === 0 && fit * (window.devicePixelRatio || 1) > 1;
  return detail.complete === complete && detail.upscaled === upscaled
    ? detail
    : { ...detail, complete, upscaled };
}
