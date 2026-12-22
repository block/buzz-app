import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";

/** How far past its scroller's edges a video starts to load, so its picture is
 * there by the time it scrolls in. */
const NEAR = "50% 0px";
/** A wait shorter than this shows nothing, so a quick start doesn't flicker. */
const BUFFERING_DELAY_MS = 300;

/** Previews loading at once. Browsers allow six connections to a host, so this
 * leaves room for the video being watched. */
const PREVIEWS = 3;
/** How long a preview loads before one that waits can take its connection. */
const TURN_MS = 5000;

/** The `src` each released element had, for StrictMode, which detaches and
 * reattaches the ref of an element that stays. */
const released = new WeakMap<HTMLVideoElement, string>();

/** Drops what a video holds. Removing the element or its `src` alone keeps its
 * download, connection and decoder until garbage collection. */
function release(element: HTMLVideoElement) {
  const src = element.getAttribute("src");
  if (src) {
    released.set(element, src);
    element.removeAttribute("src");
  }
  if (element.networkState !== HTMLMediaElement.NETWORK_EMPTY) element.load();
}

/** A video's ref that releases the element when it unmounts. */
export function useReleasedVideo(video: RefObject<HTMLVideoElement | null>) {
  return useCallback(
    (element: HTMLVideoElement | null) => {
      video.current = element;
      if (!element) return;
      const src = released.get(element);
      released.delete(element);
      if (src && !element.hasAttribute("src")) element.src = src;
      return () => {
        video.current = null;
        release(element);
      };
    },
    [video],
  );
}

/** Whether the element `watch` is attached to is on screen or about to be.
 * A virtualized list can mount several screens of rows at once. */
export function useNearScreen() {
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  const watch = useCallback((element: Element | null) => {
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => setNear(!!entries.at(-1)?.isIntersecting),
      // The margin applies only to the root's own edges, not to those of a
      // scroller inside it.
      { root: element.closest("[data-message-scroller]"), rootMargin: NEAR },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [near, watch] as const;
}

let loading = 0;
/** What starts each waiting preview, and how long its turn is. */
const queue = new Map<() => void, number>();
function startNext() {
  for (const start of queue.keys()) {
    if (loading >= PREVIEWS) return;
    queue.delete(start);
    start();
  }
}

/** Whether it is this preview's turn to load, of those that want one. */
export function usePreviewTurn(wants: boolean) {
  const [turn, setTurn] = useState(false);
  useEffect(() => {
    if (!wants) return;
    let turnMs = TURN_MS;
    let timer: ReturnType<typeof setInterval> | undefined;
    const end = () => {
      if (timer === undefined) return;
      clearInterval(timer);
      timer = undefined;
      loading--;
      startNext();
    };
    const start = () => {
      let loadedMs = 0;
      loading++;
      timer = setInterval(() => {
        loadedMs += TURN_MS;
        // One that already had a turn waits longer for the next, so a single
        // newcomer doesn't make every loading preview start over.
        const due = [...queue.values()].some((ms) => ms <= loadedMs);
        if (loadedMs < turnMs || !due) return;
        // Its next load starts over. A longer turn lets a slow one finish.
        turnMs = loadedMs * 2;
        queue.set(start, turnMs);
        setTurn(false);
        end();
      }, TURN_MS);
      setTurn(true);
    };
    queue.set(start, turnMs);
    startNext();
    return () => {
      queue.delete(start);
      end();
      setTurn(false);
    };
  }, [wants]);
  return wants && turn;
}

/** Unloads a mounted video whose `src` was taken away. */
export function useUnloadedVideo(
  video: RefObject<HTMLVideoElement | null>,
  src: string | undefined,
) {
  useLayoutEffect(() => {
    if (!src && video.current) release(video.current);
  }, [video, src]);
}

/** Whether a video that should be playing, or is seeking, waits for data. */
export function useVideoBuffering(
  video: RefObject<HTMLVideoElement | null>,
  enabled = true,
) {
  const [buffering, setBuffering] = useState(false);
  useEffect(() => {
    const element = video.current;
    if (!enabled || !element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = !element.paused;
    const sync = (event?: Event) => {
      if (event?.type === "play") started = true;
      const waiting =
        !element.error &&
        !element.ended &&
        element.readyState < HTMLMediaElement.HAVE_FUTURE_DATA &&
        // `paused` stays true while an autoplaying video first loads.
        (!element.paused || (started ? element.seeking : element.autoplay));
      if (!waiting) {
        clearTimeout(timer);
        timer = undefined;
        setBuffering(false);
      } else timer ??= setTimeout(() => setBuffering(true), BUFFERING_DELAY_MS);
    };
    const events = [
      "play",
      "playing",
      "pause",
      "waiting",
      "seeking",
      "seeked",
      "loadeddata",
      "canplay",
      "timeupdate",
      "ended",
      "emptied",
      "error",
    ];
    for (const name of events) element.addEventListener(name, sync);
    sync();
    return () => {
      clearTimeout(timer);
      for (const name of events) element.removeEventListener(name, sync);
      setBuffering(false);
    };
  }, [video, enabled]);
  return buffering;
}
