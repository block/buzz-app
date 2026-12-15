import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import type {
  AttachmentRenderer,
  AttachmentRendererProps,
  ContributionReader,
  TargetOpener,
} from "./contracts";
import { ContributionBoundary, contributionKey } from "./ContributionBoundary";
import { WithTargetOpener } from "./opener";
import { type Contribution, resolveMatch } from "../../plugins/contributions";
import type { Attachment } from "../relay/contracts";
import { RailSlot } from "../messages/PreviewRail";

const noRenderers: readonly Contribution<AttachmentRenderer>[] = [];
const noSubscribe = () => () => {};
const noSnapshot = () => noRenderers;

export function useAttachmentRenderers(
  registry: ContributionReader<AttachmentRenderer> | undefined,
) {
  return useSyncExternalStore(
    registry?.subscribe ?? noSubscribe,
    registry?.snapshot ?? noSnapshot,
    registry?.snapshot ?? noSnapshot,
  );
}

/** The rail slot `attachment`'s card gets: small for the host's own card or a
 * renderer that sets `rail`, none for a renderer that draws its own size. */
export function attachmentSlot(
  renderers: readonly Contribution<AttachmentRenderer>[],
  attachment: Attachment,
): "small" | undefined {
  const entry = resolveMatch(renderers, attachment);
  return !entry || entry.rail ? "small" : undefined;
}

type ViewProps = Omit<AttachmentRendererProps, keyof TargetOpener | "size"> & {
  registry: ContributionReader<AttachmentRenderer>;
  fallback: ReactNode;
};

/** The card the renderer that claims the attachment draws, or `fallback`.
 * When `slotted`, a renderer that sets `rail` is told its small slot, and
 * `fallback` takes that slot when a renderer that draws its own size fails. */
export function AttachmentCard({
  registry,
  fallback,
  slotted = false,
  ...props
}: ViewProps & { slotted?: boolean }) {
  const entries = useAttachmentRenderers(registry);
  const entry = resolveMatch(entries, props.attachment);
  if (!entry) return fallback;
  const failed =
    slotted && !entry.rail ? <RailSlot>{fallback}</RailSlot> : fallback;
  return (
    <ContributionBoundary key={contributionKey(entry)} fallback={failed}>
      <WithTargetOpener
        component={entry.component}
        props={
          slotted && entry.rail ? { ...props, size: "small" as const } : props
        }
        registry={registry}
        entry={entry}
      />
    </ContributionBoundary>
  );
}

/** `AttachmentCard` for a host that draws it outside a preview rail. In a row
 * of its own (`rail`), the renderers that opt in get the small slot. */
export function AttachmentView({
  rail = false,
  ...props
}: ViewProps & {
  rail?: boolean;
}) {
  const entries = useAttachmentRenderers(props.registry);
  const card = <AttachmentCard {...props} slotted={rail} />;
  if (!rail || !resolveMatch(entries, props.attachment)) return card;
  // A block each in a row, so a copied selection puts each card on its own line.
  return attachmentSlot(entries, props.attachment) ? (
    <RailSlot>{card}</RailSlot>
  ) : (
    <div>{card}</div>
  );
}
