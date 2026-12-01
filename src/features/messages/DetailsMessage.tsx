import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { useDetailsDisplayPreference } from "./details-preference";
import styles from "./Messages.module.css";

const HEADING = /^H[1-6]$/;

/** Whether the chat holds back any of the message: a later block, or a brief
 * longer than its lines. The brief follows a leading heading when an older
 * details message has one. */
function holdsBack(clip: HTMLElement) {
  const text = clip.firstElementChild;
  if (!text) return false;
  const blocks = [...text.children];
  const shown = blocks[0] && HEADING.test(blocks[0].tagName) ? 2 : 1;
  return (
    blocks.length > shown ||
    blocks
      .slice(0, shown)
      .some((block) => block.scrollHeight > block.clientHeight + 1)
  );
}

/** A details message reads in the chat as its opening brief, and expands and
 * folds in place, in a channel as in a thread. The latest one from the
 * viewer's own agent starts expanded unless the setting says otherwise, and
 * stays so as newer messages arrive. */
export function DetailsMessage({
  preview,
  onExpand,
  latestOwn = false,
}: {
  /** The whole message as the chat renders it; only its brief shows until it
   * expands. */
  preview: ReactNode;
  /** Expanding or folding, which is reading intent. */
  onExpand?: (() => void) | undefined;
  /** The conversation's latest message, from one of the viewer's agents. */
  latestOwn?: boolean | undefined;
}) {
  const opens = useDetailsDisplayPreference().display === "open";
  // Once the latest, it stays open while on screen: a newer message never
  // folds the one being read.
  const [wasLatest, setWasLatest] = useState(latestOwn);
  if (latestOwn && !wasLatest) setWasLatest(true);
  // Until it is folded or expanded, it follows the setting.
  const [toggled, setToggled] = useState<boolean>();
  const expanded = toggled ?? (opens && wasLatest);
  const toggle = (next: boolean) => {
    onExpand?.();
    setToggled(next);
  };
  const clip = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  // Expanded, nothing is held back; the toggle stays for Show less. One that
  // starts expanded offers it when there is more than its brief.
  useLayoutEffect(() => {
    const element = clip.current;
    if (!element) return;
    if (expanded) {
      setClipped((was) => was || holdsBack(element));
      return;
    }
    const measure = () => setClipped(holdsBack(element));
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [expanded]);
  return (
    <div className={styles.detailsPreview} data-clipped={clipped || undefined}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Show more is the keyboard path; this only widens the pointer target. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Show more is the keyboard path; this only widens the pointer target. */}
      <div
        ref={clip}
        className={expanded ? styles.detailsBody : styles.detailsClip}
        onClick={(event) => {
          // Links, mentions and selected text keep their own meaning.
          if (
            !clipped ||
            expanded ||
            (event.target instanceof Element &&
              event.target.closest("a, button, [role=button]")) ||
            !getSelection()?.isCollapsed
          )
            return;
          toggle(true);
        }}
      >
        {preview}
      </div>
      {clipped && (
        <span className={styles.detailsMore}>
          <Button
            variant="link"
            size="inline"
            aria-expanded={expanded}
            onClick={() => toggle(!expanded)}
          >
            {expanded ? "Show less" : "Show more"}
          </Button>
        </span>
      )}
    </div>
  );
}
