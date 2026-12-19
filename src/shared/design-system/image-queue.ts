// Work for small images that mount in bulk. A channel full of custom emoji can
// mount hundreds in one frame of a scroll; starting every load there, and
// shrinking each one, blocks many frames. This spreads that work over frames,
// images in view first, and leaves what can wait until scrolling stops.

const SCROLL_IDLE_MS = 150;
/** Loads started per frame. Each costs a fraction of a millisecond on the main
 * thread, so a scrolling frame keeps most of its time. */
const LOADS_WHILE_SCROLLING = 8;
const LOADS_AT_REST = 24;
const TOUCH_UPS_AT_REST = 8;

type Job = { element: Element; run: () => void };
/** In mount order. Rows mount ahead of the reader, so the first in is the
 * first to come into view. */
const loads = new Set<Job>();
const touchUps = new Set<Job>();
const inView = new WeakSet<Element>();
let views: IntersectionObserver | undefined;
let frame: number | undefined;
let scrolledAt = Number.NEGATIVE_INFINITY;

// Scroll events don't bubble, but they are captured.
if (typeof document !== "undefined")
  document.addEventListener(
    "scroll",
    () => {
      scrolledAt = performance.now();
    },
    { capture: true, passive: true },
  );

/** Whether anything in the page scrolled just now. */
export function scrolling() {
  return performance.now() - scrolledAt < SCROLL_IDLE_MS;
}

function take(jobs: Set<Job>, count: number, shown: boolean) {
  let left = count;
  for (const job of jobs) {
    if (left <= 0) break;
    if (shown && !inView.has(job.element)) continue;
    jobs.delete(job);
    views?.unobserve(job.element);
    job.run();
    left--;
  }
  return left;
}

function work() {
  frame = undefined;
  const moving = scrolling();
  const left = take(
    loads,
    moving ? LOADS_WHILE_SCROLLING : LOADS_AT_REST,
    true,
  );
  take(loads, left, false);
  if (!moving) take(touchUps, TOUCH_UPS_AT_REST, true);
  schedule();
}

function schedule() {
  if (frame !== undefined) return;
  if (loads.size || [...touchUps].some(({ element }) => inView.has(element)))
    frame = requestAnimationFrame(work);
}

function add(jobs: Set<Job>, element: Element, run: () => void) {
  if (typeof IntersectionObserver === "undefined") {
    run();
    return () => {};
  }
  views ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries)
      if (isIntersecting) inView.add(target);
      else inView.delete(target);
    schedule();
  });
  const job = { element, run };
  jobs.add(job);
  // The observer reports each new element once, which schedules touch-ups.
  views.observe(element);
  if (jobs === loads) schedule();
  return () => {
    if (jobs.delete(job)) views?.unobserve(element);
  };
}

/** Runs `start` in a coming frame, images in view first. Returns a cancel, so
 * a row that scrolls past first loads nothing. */
export const queueLoad = (element: Element, start: () => void) =>
  add(loads, element, start);

/** Runs `run` once `element` is in view and nothing is scrolling, for work the
 * image can be shown without. Returns a cancel. */
export const queueTouchUp = (element: Element, run: () => void) =>
  add(touchUps, element, run);
