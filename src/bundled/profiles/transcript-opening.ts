// What a profile and an agent's transcript tab share: the conversation they
// were opened from, and the way out to others.
import { useContext, useMemo, useState } from "react";
import type { AgentConversation } from "../../features/agents/service";
import { relayOrigin } from "../../features/communities/destination";
import type { Navigation } from "../../features/navigation/controller";
import { openFromPanel, PanelPane } from "../../features/panels/opening-pane";
import type { PanelProps } from "../../features/panels/service";
import {
  claimTranscriptFocus,
  readerInputs,
  type TranscriptInvocation,
} from "../../features/profiles/target";
import type { RelayData } from "../../features/relay/service";
import type { RelaySession } from "../../features/relay/session";
import { conversationOpener } from "../agents/routes";

/** This session's community, which targets opened from the panel stay in. */
export function panelCommunity(
  scope: string | undefined,
  viewer: string | undefined,
) {
  if (!scope || !viewer || !scope.endsWith(`:${viewer}`)) return undefined;
  try {
    return {
      viewer,
      communityOrigin: relayOrigin(scope.slice(0, -(viewer.length + 1))),
    };
  } catch {
    // This session has no usable navigation scope.
    return undefined;
  }
}

/** The conversation the profile was opened from. Agents keep a Solo chat or
 * a DM as one conversation, so a message's thread there is not its own. */
export function openedFrom(
  session: RelaySession,
  context:
    | Pick<NonNullable<PanelProps["context"]>, "channelId" | "rootId">
    | undefined,
  invocation?: TranscriptInvocation,
): AgentConversation | undefined {
  // A profile opened outside any conversation, such as from a new message.
  if (!context?.channelId) return undefined;
  if (invocation?.channelId === context.channelId)
    return { ...invocation, invocation: true };
  const kind = session.channels
    .list()
    .channels.find((item) => item.id === context.channelId)?.channelType;
  const whole = kind === "solo" || kind === "dm";
  return {
    channelId: context.channelId,
    ...(context.rootId && !whole && { rootId: context.rootId }),
  };
}

/** Opens a turn's conversation from the panel, while its community is ready. */
export function useConversationOpener(
  connection: ReturnType<RelayData["snapshot"]>,
  navigation: Navigation | undefined,
) {
  const pane = useContext(PanelPane);
  const scope = connection.status === "ready" ? connection.scope : undefined;
  const viewer = connection.status === "ready" ? connection.viewer : undefined;
  return useMemo(
    () =>
      scope && viewer
        ? conversationOpener(
            navigation,
            panelCommunity(scope, viewer),
            (navigator, opening) => openFromPanel(navigator, opening, pane),
          )
        : undefined,
    [scope, viewer, navigation, pane],
  );
}

/** The latest opening's message, until its transcript has shown it, and the
 * way to take a claimed opening's. */
export function useTranscriptFocus() {
  const [focus, setFocus] = useState<{
    opening: number;
    events: readonly string[];
    inputs: number;
  }>();
  const shown = useMemo(
    () =>
      focus && {
        events: focus.events,
        inputs: focus.inputs,
        done: () =>
          setFocus((current) =>
            current?.opening === focus.opening ? undefined : current,
          ),
      },
    [focus],
  );
  const claim = (opening: number) => {
    const events = claimTranscriptFocus(opening);
    // Claimed as it opens: presses and keys from here on are the reader's own.
    setFocus(events && { opening, events, inputs: readerInputs() });
  };
  return [shown, claim] as const;
}
