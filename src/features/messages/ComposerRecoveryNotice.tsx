import { WarningCircleIcon } from "../../shared/design-system/icons";
import type { RelayRecovery } from "../relay/recovery";
import { RECOVERY_NOTICE, useRecovery } from "../relay/RecoveryNotice";
import styles from "./Messages.module.css";

/** The one relay recovery notice: a small line above the composer, where the
 * eyes are while writing, once this community has had trouble connecting for
 * longer than recovery stays quiet. Recovery retries on its own, so it offers
 * no control. The region stays mounted so the line is announced when it
 * arrives. */
export function ComposerRecoveryNotice({
  recovery,
}: {
  recovery: RelayRecovery | undefined;
}) {
  const { shown } = useRecovery(recovery);
  return (
    <p
      role="status"
      data-recovery-notice=""
      className={`${styles.composerRecovery} text-caption`}
    >
      {shown && (
        <>
          <WarningCircleIcon
            size={12}
            className="text-warning"
            aria-hidden="true"
          />
          {RECOVERY_NOTICE}
        </>
      )}
    </p>
  );
}
