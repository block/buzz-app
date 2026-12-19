import type { MessageDensity, MessageWidth } from "../shared/theme/service";
import { useLingui } from "@lingui/react/macro";
import styles from "./AppearancePreview.module.css";

/** Decorative app sketch using the same semantic colors as the live interface. */
export function AppearancePreview({
  messageWidth,
  density,
  embedded = false,
}: {
  messageWidth: MessageWidth;
  density: MessageDensity;
  /** Join the preview to the related preference group. */
  embedded?: boolean;
}) {
  const effectiveWidth = density === "compact" ? "wide" : messageWidth;
  const { t } = useLingui();
  return (
    <figure
      className={styles.preview}
      data-embedded={embedded || undefined}
      aria-label={t`Appearance preview`}
    >
      <div className={styles.scene} inert aria-hidden="true">
        <div className={styles.sidebar}>
          <div className={styles.workspace}>
            <i />
            <span />
          </div>
          <div className={styles.nav}>
            <span />
          </div>
          <div className={styles.nav} data-selected>
            <span />
          </div>
          <div className={styles.nav}>
            <span />
          </div>
        </div>
        <div className={styles.conversation}>
          <div className={styles.heading}>
            <span />
          </div>
          <div
            className={styles.messageColumn}
            data-message-width={effectiveWidth}
            data-message-density={density}
          >
            <div className={styles.messages}>
              <div className={styles.received}>
                <i className={styles.avatar} />
                <div className={styles.bubble}>
                  <span />
                  <span />
                  <span className={styles.link} />
                </div>
              </div>
              <div className={styles.bubble} data-own>
                <span />
                <span />
              </div>
            </div>
            <div className={styles.composer}>
              <span />
              <i />
            </div>
          </div>
        </div>
      </div>
      <figcaption className="sr-only">
        {density === "compact"
          ? t`Illustrated preview of your current mode, accent, contrast, and compact flat-list messages that use the full conversation width.`
          : messageWidth === "narrow"
            ? t`Illustrated preview of your current mode, accent, contrast, and default bubble messages at narrow width.`
            : t`Illustrated preview of your current mode, accent, contrast, and default bubble messages at wide width.`}
      </figcaption>
    </figure>
  );
}
