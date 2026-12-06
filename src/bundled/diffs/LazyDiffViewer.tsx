import { type ComponentProps, lazy, Suspense } from "react";
import type { DiffViewer as DiffViewerComponent } from "./DiffViewer";

const DiffViewerAsync = lazy(() =>
  import("./DiffViewer").then((module) => ({ default: module.DiffViewer })),
);

/** The element whose scrolling brings `element` into view; null for the
 * page itself. A panel may allow scrolling yet grow with its content and
 * leave the scrolling to its container, so only one that overflows counts. */
export function scrollParent(element: HTMLElement) {
  for (let at = element.parentElement; at; at = at.parentElement)
    if (
      at.scrollHeight > at.clientHeight &&
      /auto|scroll|overlay/.test(getComputedStyle(at).overflowY)
    )
      return at;
  return null;
}

export function LazyDiffViewer(
  props: ComponentProps<typeof DiffViewerComponent>,
) {
  return (
    <Suspense fallback={null}>
      <DiffViewerAsync {...props} />
    </Suspense>
  );
}
