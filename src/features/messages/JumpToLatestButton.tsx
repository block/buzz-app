import {
  ArrowDownIcon,
  ArrowUpIcon,
} from "../../shared/design-system/icons/index";
import { Button } from "../../shared/design-system/ui/Button";
import styles from "./Messages.module.css";

export function JumpToLatestButton({
  visible,
  newMessageCount,
  onClick,
}: {
  visible: boolean;
  newMessageCount: number;
  onClick(): void;
}) {
  const label =
    newMessageCount > 0
      ? `${newMessageCount} new message${newMessageCount === 1 ? "" : "s"}`
      : "Jump to latest";
  return (
    <div
      className={styles.jumpToLatest}
      inert={!visible}
      aria-hidden={!visible}
      data-visible={visible}
    >
      <div className={styles.jumpToLatestSurface}>
        <Button
          data-jump-to-latest=""
          size="xs"
          shape="capsule"
          variant="ghost"
          onClick={onClick}
        >
          <ArrowDownIcon size={16} aria-hidden="true" />
          {label}
        </Button>
      </div>
    </div>
  );
}

export function JumpToStartButton({
  visible,
  loading,
  onClick,
}: {
  visible: boolean;
  loading: boolean;
  onClick(): void;
}) {
  return (
    <div
      className={`${styles.jumpToLatest} ${styles.jumpToStart}`}
      inert={!visible}
      aria-hidden={!visible}
      data-visible={visible}
    >
      <div className={styles.jumpToLatestSurface}>
        <Button
          data-jump-to-start=""
          size="xs"
          shape="capsule"
          variant="ghost"
          loading={loading}
          onClick={onClick}
        >
          <ArrowUpIcon size={16} aria-hidden="true" />
          Jump to start
        </Button>
      </div>
    </div>
  );
}
