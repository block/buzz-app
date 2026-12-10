import type { LinkPreviewRenderer } from "../conversation/contracts";
import type { Attachment } from "../relay/contracts";

/** Small holds link, file and audio cards; large holds link cards that are
 * media, in a message without attachments. */
export type RailSize = "small" | "large";

/** A large tile's width over its height, held to a range where neither a
 * panorama nor a tall phone capture crowds its neighbours out. */
const heldRatio = (ratio: number) => Math.min(2, Math.max(0.6, ratio));

/** The ratio of the large tile a link's card fills when its renderer sets
 * `rail` and declares the card media; otherwise undefined. */
export function linkMediaRatio(
  renderer: LinkPreviewRenderer,
  url: string,
): number | undefined {
  if (!renderer.rail) return undefined;
  try {
    const aspect = renderer.media?.(url)?.aspect;
    return typeof aspect === "number" && Number.isFinite(aspect) && aspect > 0
      ? heldRatio(aspect)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The size of a sent message's preview rail, from what the message names,
 * never from what its cards draw or load, so it is right on the first frame
 * and never changes. Link cards that are media are large only in a message
 * without attachments; beside any, they stay small. The composer's rail is
 * always small. */
export function railSize({
  attachments,
  links,
}: {
  /** The message's own attachments, without those a message renderer draws. */
  attachments: readonly Attachment[];
  /** Each of its links that has a preview renderer: its `linkMediaRatio`. */
  links: readonly (number | undefined)[];
}): RailSize {
  return !attachments.length &&
    links.length > 0 &&
    links.every((ratio) => ratio !== undefined)
    ? "large"
    : "small";
}
