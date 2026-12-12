import { TypingDots } from "../../shared/design-system/ui/TypingDots";
import { ShimmerText } from "../../shared/design-system/ui/ShimmerText";
import styles from "./ActivityStepPreview.module.css";

/** A live cue with optional host-owned status, never harness step text. */
export function ActivityStepPreview({
  stopping,
  state,
}: {
  stopping?: boolean | undefined;
  state: "waiting" | "working";
}) {
  return (
    <span className={styles.stepPreview}>
      <TypingDots size="message" state={state} />
      {stopping && (
        <span className={styles.stepText}>
          <ShimmerText active>Stopping…</ShimmerText>
        </span>
      )}
    </span>
  );
}
