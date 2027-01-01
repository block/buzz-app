import { useLayoutEffect, useState, type RefObject } from "react";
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
  /** The conversation's composer is in view, with nothing drawn over it. */
  ready: boolean;
}) {
  const tours = useTours();
  const unseen = useUnseen(useSeen(), messagesLeftTourKey);
  const moved = useMessageDensity() !== "compact";
  const due = ready && moved && unseen;
  const shown = useOnScreen(conversation, due);
  const turn = useTourTurn(tours, messagesLeftTourKey, due && shown);
  const [anchor, setAnchor] = useState<Element | null>(null);
  useLayoutEffect(() => {
    if (turn)
      setAnchor(
        conversation.current?.querySelector("[data-message-composer]") ?? null,
      );
  }, [conversation, turn]);
  if (!turn || !anchor) return null;
  return (
    <Tour
      open
      label="What’s new in conversations"
      pages={pages}
      anchor={anchor}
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
