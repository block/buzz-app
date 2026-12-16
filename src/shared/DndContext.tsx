import {
  type AutoScrollOptions,
  type ClientRect,
  type DndContextProps,
  DndContext as KitDndContext,
  useDndContext,
  useDndMonitor,
} from "@dnd-kit/core";
import { useEffect, useState } from "react";

type Point = { x: number; y: number };

/** Which ways the pointer has moved since the drag began. */
type Moved = { left: boolean; right: boolean; up: boolean; down: boolean };

type Drag = { translate: Point; moved: Moved };

const STARTED: Drag = {
  translate: { x: 0, y: 0 },
  moved: { left: false, right: false, up: false, down: false },
};

/** dnd-kit's own pace: one step every 5 ms. */
const INTERVAL = 5;

type AutoScroll = Pick<AutoScrollOptions, "acceleration" | "threshold">;

type Props = Omit<DndContextProps, "autoScroll"> & {
  /** As dnd-kit's options: the edge band as a share of the list, and its speed. */
  autoScroll?: AutoScroll;
};

/**
 * dnd-kit's DndContext with the app's own auto-scroll, for every drag in the
 * app. dnd-kit's auto-scroller is off, which leaves its layout shift
 * compensation on.
 */
export function DndContext({ autoScroll, children, ...props }: Props) {
  return (
    <KitDndContext {...props} autoScroll={{ enabled: false }}>
      <AutoScroller {...autoScroll} />
      {children}
    </KitDndContext>
  );
}

/**
 * Scrolls a list while a dragged item is held near its edge: the same edge
 * bands, speeds and choice of list as dnd-kit's auto-scroller, which moves
 * the list with scrollBy.
 *
 * In WebKit, repeated scrollBy calls let the page and compositor drift apart,
 * so the list is painted away from where it responds. Whole steps stop that
 * only without page zoom; setting the position stops it under zoom too. An
 * idle axis is left alone, and so is a non-finite step (a threshold of 0
 * divides by zero): scrollBy ignored that, and setting it would jump the list
 * to 0.
 */
function AutoScroller({
  acceleration = 10,
  threshold: { x: bandX, y: bandY } = { x: 0.2, y: 0.2 },
}: AutoScroll) {
  const { activatorEvent, scrollableAncestors, scrollableAncestorRects } =
    useDndContext();
  const [drag, setDrag] = useState<Drag>();
  useDndMonitor({
    onDragStart: () => setDrag(STARTED),
    onDragMove: ({ active }) => {
      // How far the pointer is from where it pressed. The event's delta also
      // counts how far the lists have scrolled, so it would feed back.
      const { initial, translated } = active.rect.current;
      if (!initial || !translated) return;
      const to = {
        x: translated.left - initial.left,
        y: translated.top - initial.top,
      };
      setDrag((from) => from && follow(from, to));
    },
    onDragEnd: () => setDrag(undefined),
    onDragCancel: () => setDrag(undefined),
  });
  useEffect(() => {
    // Only a drag begun by a pointer or mouse press has a pointer to follow.
    // dnd-kit does not auto-scroll a keyboard drag either.
    if (!drag || !(activatorEvent instanceof MouseEvent)) return;
    const pointer = {
      x: activatorEvent.clientX + drag.translate.x,
      y: activatorEvent.clientY + drag.translate.y,
    };
    // Outermost first, and the first list with somewhere to go is the one.
    for (let index = scrollableAncestors.length - 1; index >= 0; index -= 1) {
      const list = scrollableAncestors[index];
      const rect = scrollableAncestorRects[index];
      if (!list || !rect) continue;
      const step = scrollStep(list, rect, pointer, drag.moved, acceleration, {
        x: bandX,
        y: bandY,
      });
      if (!(Math.abs(step.x) > 0 || Math.abs(step.y) > 0)) continue;
      const timer = setInterval(() => {
        if (step.x && Number.isFinite(step.x)) list.scrollLeft += whole(step.x);
        if (step.y && Number.isFinite(step.y)) list.scrollTop += whole(step.y);
      }, INTERVAL);
      return () => clearInterval(timer);
    }
  }, [
    drag,
    activatorEvent,
    scrollableAncestors,
    scrollableAncestorRects,
    acceleration,
    bandX,
    bandY,
  ]);
  return null;
}

/** The drag after the pointer moves to `to`, or the same one if it has not. */
function follow(from: Drag, to: Point): Drag {
  const { translate, moved } = from;
  if (to.x === translate.x && to.y === translate.y) return from;
  return {
    translate: to,
    moved: {
      left: moved.left || to.x < translate.x,
      right: moved.right || to.x > translate.x,
      up: moved.up || to.y < translate.y,
      down: moved.down || to.y > translate.y,
    },
  };
}

/**
 * How far one step scrolls `list` on each axis, as dnd-kit works it out: the
 * speed grows with how deep into an edge's band the pointer is, a list at its
 * end does not scroll that way, and nothing scrolls a way the pointer has not
 * moved since the drag began.
 */
function scrollStep(
  list: Element,
  rect: ClientRect,
  pointer: Point,
  moved: Moved,
  acceleration: number,
  threshold: Point,
): Point {
  const page = list === document.scrollingElement;
  const maxLeft = list.scrollWidth - (page ? innerWidth : list.clientWidth);
  const maxTop = list.scrollHeight - (page ? innerHeight : list.clientHeight);
  const band = { x: rect.width * threshold.x, y: rect.height * threshold.y };
  const speed = (depth: number, size: number) =>
    acceleration * Math.abs(depth / size);
  const step = { x: 0, y: 0 };
  if (list.scrollTop > 0 && pointer.y <= rect.top + band.y) {
    if (moved.up) step.y = -speed(rect.top + band.y - pointer.y, band.y);
  } else if (list.scrollTop < maxTop && pointer.y >= rect.bottom - band.y) {
    if (moved.down) step.y = speed(rect.bottom - band.y - pointer.y, band.y);
  }
  if (list.scrollLeft < maxLeft && pointer.x >= rect.right - band.x) {
    if (moved.right) step.x = speed(rect.right - band.x - pointer.x, band.x);
  } else if (list.scrollLeft > 0 && pointer.x <= rect.left + band.x) {
    if (moved.left) step.x = -speed(rect.left + band.x - pointer.x, band.x);
  }
  return step;
}

/** Rounds away from zero, so the slowest step is a whole pixel. */
const whole = (value: number) => Math.sign(value) * Math.ceil(Math.abs(value));
