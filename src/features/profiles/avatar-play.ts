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

/** One play shared by several copies of the same avatar, such as a portrait
 * and the backdrop behind it. Copies that join with the same `key` before it
 * starts wait for each other's first frame, then share one timer and fade; if
 * one can't play, none does. `start` says whether the play has started. */
export function avatarPlayTogether() {
  let forming:
    | {
        key: string;
        copies: Set<(phase: AvatarPlayPhase) => void>;
        waiting: Set<(phase: AvatarPlayPhase) => void>;
        play: ReturnType<typeof avatarPlay>;
      }
    | undefined;
  return (key: string, onPhase: (phase: AvatarPlayPhase) => void) => {
    if (forming?.key !== key) {
      const copies = new Set<(phase: AvatarPlayPhase) => void>();
      const play = avatarPlay((phase) => {
        // Started or dropped: the next copy to join begins another play.
        if (forming?.copies === copies) forming = undefined;
        for (const copy of copies) copy(phase);
      });
      forming = { key, copies, waiting: new Set(), play };
    }
    const { copies, waiting, play } = forming;
    copies.add(onPhase);
    waiting.add(onPhase);
    return {
      start(playMs: number) {
        waiting.delete(onPhase);
        if (waiting.size) return false;
        play.start(playMs);
        return true;
      },
      end: play.end,
    };
  };
}
