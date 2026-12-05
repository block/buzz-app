import { useState } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import {
  messageLinkReference,
  type ForwardReference,
} from "./forward-clipboard";
import styles from "./ForwardMessage.module.css";

/** Sharing a copy is a sender choice, never a side effect of rendering a URL. */
export function MessageLinkPreviewOffer({
  text,
  scope,
  disabled,
  onInclude,
}: {
  text: string;
  scope: string;
  disabled: boolean;
  onInclude(reference: ForwardReference): void;
}) {
  const [dismissed, setDismissed] = useState(false);
  const reference = messageLinkReference(text, scope);
  if (!reference || dismissed) return null;
  return (
    <div className={styles.preview}>
      <span className="text-body-sm">
        Include a message preview? This shares a saved copy with the recipients,
        even if they can’t access the original conversation.
      </span>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          disabled={disabled}
          onClick={() => setDismissed(true)}
        >
          Link only
        </Button>
        <Button
          size="sm"
          variant="prominent"
          disabled={disabled}
          onClick={() => onInclude(reference)}
        >
          Include message
        </Button>
      </div>
    </div>
  );
}
