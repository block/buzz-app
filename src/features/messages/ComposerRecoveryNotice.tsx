import { WarningCircleIcon } from "../../shared/design-system/icons";
import type { RelayRecovery } from "../relay/recovery";
import {
  RECOVERY_RETRYING,
  RECOVERY_TITLE,
  useRecovery,
} from "../relay/RecoveryNotice";
import styles from "./Messages.module.css";

/** In the gap under the composer, so nothing moves when it comes or goes:
 * this community has had trouble connecting for longer than recovery stays
 * quiet. Nothing to decide, so no control. The top bar icon announces it, so
 * this does not. */
export function ComposerRecoveryNotice({
  recovery,
}: {
  recovery: RelayRecovery | undefined;
}) {
  if (!useRecovery(recovery).shown) return null;
  return (
    <p
      className={`${styles.composerRecovery} text-caption`}
      data-composer-recovery=""
    >
      <WarningCircleIcon
        size={12}
        className="text-warning"
        aria-hidden="true"
      />
      <span>
        {RECOVERY_TITLE}. {RECOVERY_RETRYING}
      </span>
    </p>
  );
}
