import { useState } from "react";
import { StillFrame } from "../../shared/design-system/ui/StillFrame";
import { bundledMediaUrl } from "./media-url";

/** A listing doesn't say whether its picture moves, so its format decides.
 * Bundled pictures are all stills, so they skip the canvas. */
export function mayMove(src: string) {
  const path = src.split(/[?#]/, 1)[0] ?? "";
  return !bundledMediaUrl(src) && /\.(?:webp|gif)$/i.test(path);
}

/** A marketplace picture that rests on its first frame. An animated one left
 * playing makes WebKit keep decoding it, so it moves only while `live`. Gone
 * once it fails. Key it by `src`. */
export function ListingPicture({
  src,
  live = false,
  fit,
  position,
  onFail,
}: {
  src: string;
  live?: boolean;
  fit?: "cover" | "contain";
  position?: "center" | "top left";
  onFail?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const [liveFailed, setLiveFailed] = useState(false);
  // Leaving allows another try on the next hover.
  if (!live && liveFailed) setLiveFailed(false);
  if (failed) return null;
  const fail = () => {
    setFailed(true);
    onFail?.();
  };
  const image = (onError: () => void) => (
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={onError}
    />
  );
  if (!mayMove(src)) return image(fail);
  return (
    <>
      <StillFrame
        src={src}
        onFail={fail}
        {...(fit && { fit })}
        {...(position && { position })}
      />
      {/* Over the still frame, which stays so leaving never shows a blank. */}
      {live && !liveFailed && image(() => setLiveFailed(true))}
    </>
  );
}
