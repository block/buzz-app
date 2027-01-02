import type { RefObject } from "react";
import {
  useComposerCovered,
  useComposerHost,
  useComposerScope,
} from "../../features/messages/composer-overlay";
import { coverReading } from "../../features/messages/use-reading";
import { useTourTurn } from "../../features/tours/react";
import { useUnseen } from "../../shared/design-system/ui/EducationHint";
import {
  SchematicConversation,
  SchematicMessage,
  SchematicScene,
} from "../../shared/design-system/ui/Schematic";
import { Tour, type TourPage } from "../../shared/design-system/ui/Tour";
import { useMessageDensity } from "../../shared/theme/message-density";
import { messagesLeftTourKey, useSeen, useTours } from "./seen-context";
import { useOnScreen } from "./useOnScreen";

const pages: readonly TourPage[] = [
  {
    id: "messages-left",
    title: "Your messages moved left",
    description:
      "Everyone’s messages now line up on one side, so conversations are easier to follow.",
    visual: (
      <SchematicScene>
        <SchematicConversation>
          <SchematicMessage />
          <SchematicMessage length="long" tone="accent" motion="to-start" />
          <SchematicMessage length="short" />
          <SchematicMessage tone="accent" motion="to-start" />
        </SchematicConversation>
      </SchematicScene>
    ),
  },
];

/** Tells people who used Buzz before once, above the composer, that their own
 * messages moved to the left. Compact never mirrored them, so it stays quiet
 * there. */
export function MessagesLeftTour({
  conversation,
  ready,
}: {
  conversation: RefObject<HTMLElement | null>;
  /** The conversation is in view, with no thread drawn over its composer. */
  ready: boolean;
}) {
  const handle = useComposerScope()?.handle;
  // The dock, not its form: the scheduled line above the form stays clear.
  const dock = useComposerHost(handle)?.dock;
  const covered = useComposerCovered(handle);
  const tours = useTours();
  const unseen = useUnseen(useSeen(), messagesLeftTourKey);
  const moved = useMessageDensity() !== "compact";
  const due = ready && !!dock && !covered && moved && unseen;
  const shown = useOnScreen(conversation, due);
  const turn = useTourTurn(tours, messagesLeftTourKey, due && shown);
  if (!turn || !dock) return null;
  return (
    <Tour
      ref={coverReading}
      open
      label="What’s new in conversations"
      pages={pages}
      anchor={dock}
      backdrop={{
        src: "/tour-card-bg.mp4",
        poster: "/tour-card-bg-poster.jpg",
      }}
      side="top"
      align="end"
      onDismiss={() => tours?.end(messagesLeftTourKey)}
    />
  );
}
