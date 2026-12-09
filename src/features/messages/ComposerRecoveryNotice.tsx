import { WarningCircleIcon } from "../../shared/design-system/icons";
import type { RelayRecovery } from "../relay/recovery";
import {
  RECOVERY_RETRYING,
  RECOVERY_TITLE,
  useRecovery,
} from "../relay/RecoveryNotice";
import styles from "./OutsideMentions.module.css";

/** Above the composer, where the eyes are while writing: this community has
 * had trouble connecting for longer than recovery stays quiet. Nothing to
 * decide, so no control. The top bar icon announces it, so this does not. */
export function ComposerRecoveryNotice({
  recovery,
}: {
  recovery: RelayRecovery | undefined;
}) {
  if (!useRecovery(recovery).shown) return null;
  return (
    <div className={`${styles.strip} text-body-sm`} data-composer-recovery="">
      <div className={styles.row}>
        <span className={styles.icon} aria-hidden="true">
          <WarningCircleIcon size={16} className="text-warning" />
        </span>
        <span className={styles.text}>
          {RECOVERY_TITLE}. {RECOVERY_RETRYING}
        </span>
      </div>
    </div>
  );
}
