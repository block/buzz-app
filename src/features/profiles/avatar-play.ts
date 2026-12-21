/** The fade back to the still: --duration-settle. */
const FADE_MS = 220;

/** One play of an avatar over its still: `playing` from its first frame, then
 * `ending` while it fades back, then undefined once it is gone. */
export type AvatarPlayPhase = "playing" | "ending" | undefined;

/** Times one play, for a picture or a video. `start` once its first frame is
 * ready; `end` fades back early, or drops a play that never showed. */
export function avatarPlay(onPhase: (phase: AvatarPlayPhase) => void) {
  let showing = false;
  let ended = false;
  let playing = 0;
  const end = () => {
    if (ended) return;
    ended = true;
    window.clearTimeout(playing);
    if (!showing) {
      onPhase(undefined);
      return;
    }
    onPhase("ending");
    window.setTimeout(() => onPhase(undefined), FADE_MS);
  };
  const start = (playMs: number) => {
    if (ended || showing) return;
    showing = true;
    onPhase("playing");
    playing = window.setTimeout(end, playMs);
  };
  return { start, end };
}
