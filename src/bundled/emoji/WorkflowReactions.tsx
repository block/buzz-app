import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { ComposerSession } from "../../features/messages/composer-session";
import { isReactionShortcode } from "../../features/relay/emoji";
import { UUID } from "../../features/workflows/protocol";
import type { WorkflowCapability } from "../../features/workflows/types";
import { ArrowsClockwiseIcon } from "../../shared/design-system/icons";
import { InlineHeader } from "../../shared/design-system/ui/Header";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { LoadingRegion } from "../../shared/design-system/ui/LoadingRegion";
import { useWorkflowView } from "../workflows/useWorkflowView";
import { workflowReactions } from "./workflow-reactions";
import styles from "./Emoji.module.css";

type Props = {
  capability: WorkflowCapability;
  channelId: string;
  session: Pick<ComposerSession, "emoji" | "media">;
  disabled: boolean;
  choose(emoji: string): void;
};

export default function WorkflowReactions(props: Props) {
  // Some chooser hosts have no message target (for example a video comment).
  if (!UUID.test(props.channelId)) return null;
  return <Choices {...props} />;
}
function Choices({ capability, channelId, session, disabled, choose }: Props) {
  const { snapshot, refresh } = useWorkflowView(
    // Single-channel discovery is bounded to one page, never a full inventory.
    useCallback(
      () => capability.definitions(channelId),
      [capability, channelId],
    ),
  );
  useEffect(() => {
    // Capability invalidation purges old choices; reread only while open.
    if (snapshot?.status === "idle") void refresh();
  }, [snapshot?.status, refresh]);
  const catalog = useSyncExternalStore(
    session.emoji.subscribe,
    session.emoji.snapshot,
    session.emoji.snapshot,
  );
  // The view retains data while refreshing and purges it on invalidation.
  const choices = useMemo(
    () => workflowReactions(snapshot?.data.items ?? [], channelId),
    [snapshot?.data, channelId],
  );
  if (!snapshot) return null;
  if (snapshot.status === "unavailable")
    return (
      <p className={styles.emojiStatus}>
        Workflow reactions unavailable. The emoji picker still works.
      </p>
    );
  const pending = snapshot.status === "idle" || snapshot.status === "loading";
  const failed = snapshot.status === "error";
  const available = choices.items.flatMap(({ emoji, labels }) => {
    const custom = isReactionShortcode(emoji)
      ? catalog.entries.find((entry) => `:${entry.shortcode}:` === emoji)
      : undefined;
    const source = custom && session.media(custom.url);
    // Resolve aliases before deciding whether discovery is empty or partial.
    return isReactionShortcode(emoji) && !source
      ? []
      : [{ emoji, labels, source }];
  });
  const incomplete =
    choices.incomplete ||
    snapshot.data.partial ||
    available.length !== choices.items.length;
  // This panel is explicitly opened. Keep its header/control mounted through
  // loading, errors and empty results so refresh/retry never loses focus.
  const refreshLabel = failed
    ? "Retry workflow reactions"
    : "Refresh workflow reactions";
  return (
    <LoadingRegion
      pending={pending}
      label="Loading workflow reactions…"
      statusVisibility="screen-reader"
    >
      <section
        className={styles.workflowReactions}
        aria-label="Workflow reactions"
      >
        <InlineHeader
          title="Workflow reactions"
          actions={
            <IconButton
              aria-label={refreshLabel}
              title={refreshLabel}
              icon={<ArrowsClockwiseIcon size={16} />}
              loading={pending}
              onClick={() => void refresh()}
            />
          }
        />
        {failed ? (
          <p>
            Workflow reactions could not be checked. The emoji picker still
            works.
          </p>
        ) : available.length > 0 ? (
          <p className="text-caption">
            Configured triggers; other conditions may apply.
          </p>
        ) : !pending && !incomplete ? (
          <p className="text-caption">No configured workflow reactions.</p>
        ) : null}
        <div className={styles.workflowReactionGrid}>
          {available.map(({ emoji, labels, source }) => {
            const label = `${emoji}: ${labels.join("; ")}`;
            return (
              <IconButton
                key={emoji}
                aria-label={label}
                title={label}
                size="lg"
                disabled={disabled}
                onClick={() => choose(emoji)}
                {...(source
                  ? {
                      icon: (
                        <img
                          className={styles.workflowReactionImage}
                          src={source}
                          alt=""
                        />
                      ),
                    }
                  : { emoji })}
              />
            );
          })}
        </div>
        {incomplete && (
          <p className="text-caption">
            Some workflow triggers could not be listed.
          </p>
        )}
      </section>
    </LoadingRegion>
  );
}
