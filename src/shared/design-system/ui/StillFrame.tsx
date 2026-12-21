import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useReadyImage } from "../useReadyImage";

/** Whether the host keeps every avatar still. */
export const AvatarsStillContext = createContext(false);

/** Whether to draw only this picture's first frame. The relay sends stills of
 * its own pictures; one hosted elsewhere, or inline, may animate. */
export function useStillFrame(src: string | null | undefined) {
  const still = useContext(AvatarsStillContext);
  return still && /^(?:https:|data:image\/(?:gif|png|webp);)/.test(src ?? "");
}

function draw(image: HTMLImageElement | null, canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  if (!context || !image) return false;
  // An SVG may have no size of its own.
  const width = image.naturalWidth || 512;
  const height = image.naturalHeight || 512;
  const scale = Math.min(1, 1024 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  try {
    // A canvas draws an animated image's first frame, and never advances it.
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return true;
  } catch {
    return false;
  }
}

/** A picture's first frame, with `fallback` until it's drawn or if it can't
 * be. Key it by `src`. */
export function StillFrame({
  src,
  fallback,
}: {
  src: string;
  fallback?: ReactNode;
}) {
  const { status, image } = useReadyImage(src, "eager");
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState<boolean>();
  const { ref } = image;
  useLayoutEffect(() => {
    if (status === "loaded" && drawn === undefined && canvas.current)
      setDrawn(draw(ref.current, canvas.current));
  }, [status, drawn, ref]);
  return (
    <>
      {drawn === undefined && status !== "failed" && (
        <img {...image} hidden alt="" referrerPolicy="no-referrer" />
      )}
      <canvas ref={canvas} hidden={!drawn} data-loaded={drawn} />
      {!drawn && fallback}
    </>
  );
}
