import type { Communities } from "../communities/service";
import type { RelaySession } from "../relay/session";
import { communityDestination } from "../communities/destination";
import { observeCommunityUnread, type UnreadGates } from "./community-unread";
import type { DockBadge } from "./indicator";

/** Notification gates: only conversations they allow light the indicator. */
export type IndicatorGates = UnreadGates;

/** A host projection of the selected community's existing evidence, never a
 * new read owner. It counts the mentions, DMs and followed-thread replies the
 * community picker counts, and shows a dot for other unread activity or while
 * that count isn't current. */
export function bindUnreadIndicator(
  communities: Communities,
  project: (badge: DockBadge) => void,
  gates?: IndicatorGates,
) {
  let closed = false;
  let session: RelaySession | undefined;
  let identity = "";
  let previous: DockBadge | undefined;
  let stopObserving = () => {};
  const publish = (badge: DockBadge) => {
    if (badge === previous) return;
    previous = badge;
    project(badge);
  };
  const update = () => {
    if (closed) return;
    const client = communities.snapshot();
    const relay = communities.relay.snapshot();
    const next = `${client.viewer ?? ""}:${client.selected ?? ""}`;
    const owned =
      relay.status === "ready" &&
      client.viewer &&
      relay.viewer === client.viewer &&
      client.memberships.some((item) => item.id === client.selected)
        ? relay.session
        : undefined;
    if (session === owned && identity === next) return;
    stopObserving();
    stopObserving = () => {};
    session = owned;
    identity = next;
    publish(false);
    if (!owned) return;
    stopObserving = observeCommunityUnread(
      owned,
      client.viewer as string,
      communityDestination(client.selected as string).url,
      (state, _sampled, current) =>
        publish(
          current && state && state.attention > 0
            ? state.attention
            : !!state?.unread,
        ),
      gates,
    );
  };
  const stop = communities.subscribe(update);
  const stopRelay = communities.relay.subscribe(update);
  update();
  return () => {
    if (closed) return;
    closed = true;
    stop();
    stopRelay();
    stopObserving();
    session = undefined;
    publish(false);
  };
}
