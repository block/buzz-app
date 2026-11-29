import { ArrowUpIcon } from "../../shared/design-system/icons/index";
import { Button } from "../../shared/design-system/ui/Button";
import styles from "./Messages.module.css";

export function JumpToTopButton({
  visible,
  onClick,
}: {
  visible: boolean;
  onClick(): void;
}) {
  return (
    <div
      className={styles.jumpToTop}
      inert={!visible}
      aria-hidden={!visible}
      data-visible={visible}
    >
      <div className={styles.jumpToLatestSurface}>
        <Button
          data-jump-to-top=""
          size="xs"
          shape="capsule"
          variant="ghost"
          onClick={onClick}
        >
          <ArrowUpIcon size={16} aria-hidden="true" />
          Jump to top
        </Button>
      </div>
    </div>
  );
}
