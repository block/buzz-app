import { useCallback, useId, useState, type ReactNode } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import styles from "./CollapsibleMessage.module.css";

/** A long message stays a few lines until opened. Collapses by rendered
 * height, so wrapped prose and code follow the same limit. */
export function CollapsibleMessage({
  children,
  compact = false,
  expandLabel = "Show full message",
}: {
  children: ReactNode;
  compact?: boolean;
  expandLabel?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const id = useId();
  const measure = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const check = () => setOverflows(node.scrollHeight > node.clientHeight + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <>
      <div
        id={id}
        ref={measure}
        className={styles.body}
        data-compact={compact || undefined}
        data-expanded={expanded || undefined}
        data-overflows={overflows || undefined}
        onFocusCapture={(event) => {
          // A mouse press focuses a link before release. Keep it under the pointer.
          if (overflows && event.target.matches(":focus-visible"))
            setExpanded(true);
        }}
      >
        {children}
      </div>
      {(overflows || expanded) && (
        <Button
          size="inline"
          variant="subtle"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show less" : expandLabel}
        </Button>
      )}
    </>
  );
}
