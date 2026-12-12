import { TypingDots } from "../../shared/design-system/ui/TypingDots";
import { ShimmerText } from "../../shared/design-system/ui/ShimmerText";
import styles from "./ActivityStepPreview.module.css";

/** Only explicitly authored progress (or a host status), never harness step text. */
export function ActivityStepPreview({
  stopping,
  progress,
  state,
}: {
  stopping?: boolean | undefined;
  progress?: string | undefined;
  state: "waiting" | "working";
}) {
  const text = stopping ? "Stopping…" : progress;
  return (
    <span className={styles.stepPreview}>
      {(!text || stopping) && <TypingDots size="message" state={state} />}
      <span className={styles.stepText} aria-live="polite" dir="auto">
        {text && <ShimmerText active>{text}</ShimmerText>}
      </span>
    </span>
  );
}
