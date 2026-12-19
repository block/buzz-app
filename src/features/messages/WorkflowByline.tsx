import { Button } from "../../shared/design-system/ui/Button";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { InfoIcon } from "../../shared/design-system/icons";
import { useLingui } from "@lingui/react/macro";
import {
  PopoverRoot,
  PopoverTrigger,
  PopoverPopup,
  PopoverTitle,
  PopoverDescription,
} from "../../shared/design-system/ui/Popover";
import { profileTarget } from "../profiles/target";
import styles from "./Messages.module.css";

export function WorkflowByline({
  ownerId,
  ownerName,
  canOpenLink,
  onOpenLink,
}: {
  ownerId: string;
  ownerName: string;
  canOpenLink?: ((url: string) => boolean) | undefined;
  onOpenLink(url: string): boolean;
}) {
  const { t } = useLingui();
  const target = profileTarget(ownerId);
  return (
    <span className={styles.workflowAttribution}>
      <strong className={styles.author}>{t`Workflow`}</strong>
      <span className={styles.workflowOwner}>
        <span aria-hidden="true">· </span>
        {t`owned by`}{" "}
        {target && canOpenLink?.(target) ? (
          <Button
            variant="link"
            size="inline"
            aria-label={t`View workflow owner ${ownerName} profile`}
            onClick={() => onOpenLink(target)}
          >
            {ownerName}
          </Button>
        ) : (
          ownerName
        )}
      </span>
      <PopoverRoot>
        <PopoverTrigger
          openOnHover="preview"
          render={
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={t`Workflow message details`}
              icon={<InfoIcon />}
            />
          }
        />
        <PopoverPopup size="compact">
          <PopoverTitle>Workflow message</PopoverTitle>
          <PopoverDescription>
            Sent automatically by a workflow. Its owner set it up but didn’t
            send this message personally.
          </PopoverDescription>
        </PopoverPopup>
      </PopoverRoot>
    </span>
  );
}
