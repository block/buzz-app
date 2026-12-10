import { useEffect, useRef, type RefObject } from "react";
import { saveData } from "../relay/media";
import { isNativeMediaSource, isProxySource } from "./attachment-source";

/** Once the shown image has loaded, read its gallery neighbors' originals so
 * the next step paints from cache instead of waiting on a read. Only relay-
 * hosted neighbors are prefetched (never unsolicited third-party URLs), at most
 * two are held, and only while the gallery is open. */
export function useGalleryReadAhead(
  image: RefObject<HTMLImageElement | null>,
  source: string | undefined,
  neighbors: readonly (string | undefined)[],
) {
  const held = useRef<readonly (readonly [string, HTMLImageElement])[]>([]);
  const wanted: string[] = [];
  for (const neighbor of neighbors) {
    if (
      neighbor &&
      neighbor !== source &&
      (isProxySource(neighbor) || isNativeMediaSource(neighbor)) &&
      !wanted.includes(neighbor)
    )
      wanted.push(neighbor);
  }
  const key = wanted.join("\n");
  useEffect(() => {
    // The stage keys its image by source: wait on the element now shown.
    void source;
    const current = image.current;
    if (!key || !current || saveData() || typeof Image === "undefined") return;
    let active = true;
    const read = () => {
      if (!active) return;
      // Keep the previous step's reads until these exist: one of them may be
      // the image now on stage, still loading.
      held.current = key.split("\n").map((url) => {
        const kept = held.current.find(([read]) => read === url);
        if (kept) return kept;
        const element = new Image();
        element.decoding = "async";
        element.referrerPolicy = "no-referrer";
        element.src = url;
        return [url, element] as const;
      });
    };
    if (current.complete) read();
    else {
      current.addEventListener("load", read, { once: true });
      current.addEventListener("error", read, { once: true });
    }
    return () => {
      active = false;
      current.removeEventListener("load", read);
      current.removeEventListener("error", read);
    };
  }, [image, source, key]);
  useEffect(
    () => () => {
      held.current = [];
    },
    [],
  );
}
