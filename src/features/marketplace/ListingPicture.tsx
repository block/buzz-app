import { useState } from "react";
import { StillFrame } from "../../shared/design-system/ui/StillFrame";

// A listing doesn't say whether its picture moves, so its format decides.
const MAY_MOVE = /\.(?:webp|gif)(?=$|[?#])/i;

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
  if (!MAY_MOVE.test(src)) return image(fail);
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
