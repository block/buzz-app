import { useState } from "react";
import { LoadingRegion } from "../../shared/design-system/ui/LoadingRegion";
import styles from "./Messages.module.css";
import loading from "./MessageLoading.module.css";

const TIMELINE_QUIET_MS = 150;

/** Read placeholders share message geometry; announcements retain the quiet
 * delay, for screen readers only. Threads usually open at once, so a thread
 * keeps the waiting area and its announcement but draws no placeholders:
 * a brief flash of them reads as jank. */
export function MessageLoading({
  label = "Loading messages…",
  placeholders = true,
  timelineSince,
}: {
  label?: string;
  placeholders?: boolean;
  /** The head read and the opening fill share one quiet period. */
  timelineSince?: number;
}) {
  const inTimeline = timelineSince !== undefined;
  const [delayMs] = useState(() =>
    inTimeline
      ? TIMELINE_QUIET_MS - (performance.now() - timelineSince)
      : undefined,
  );
  return (
    <div
      className={inTimeline ? loading.timeline : styles.threadLoading}
      data-message-waiting=""
    >
      <LoadingRegion
        pending
        delayMs={delayMs}
        label={label}
        statusVisibility="screen-reader"
      >
        {(shown) =>
          placeholders &&
          (!inTimeline || shown) && (
            <div
              className={loading.messages}
              aria-hidden="true"
              data-message-loading=""
            >
              {[0, 1, 2].map((row) => (
                <div key={row} className={loading.row}>
                  <span className={`${loading.box} ${loading.avatar}`} />
                  <div className={loading.body}>
                    <span className={`${loading.box} ${loading.name}`} />
                    <span className={`${loading.box} ${loading.text}`} />
                    <span className={`${loading.box} ${loading.tail}`} />
                  </div>
                </div>
              ))}
            </div>
          )
        }
      </LoadingRegion>
    </div>
  );
}
