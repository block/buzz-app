import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import type {
  ConversationExtensions,
  MessageAction,
} from "../conversation/contracts";
import type { ChannelMessage } from "../relay/contracts";
import type { RelaySession } from "../relay/session";
import { continuesMessageGroup } from "./message-grouping";

type Actions = ConversationExtensions["actions"] | undefined;

/** Keep broken optional actions out of both the byline and its grouping decision. */
export function actionMatches(
  action: MessageAction,
  row: ChannelMessage,
  session: RelaySession,
) {
  try {
    return action.matches(row, session);
  } catch {
    return false;
  }
}

/** Follow registry replacements and actions whose matches can change in place. */
export function useActionSubscription(
  registry: Actions,
  changes: { current: number },
  markersOnly = false,
) {
  return useCallback(
    (listener: () => void) => {
      if (!registry) return () => {};
      let stops: (() => void)[] = [];
      const stopActions = () => {
        for (const stop of stops) {
          try {
            stop();
          } catch {
            // Ignore teardown failures from optional actions.
          }
        }
        stops = [];
      };
      const changed = () => {
        changes.current++;
        listener();
      };
      const follow = () => {
        stopActions();
        for (const action of registry.snapshot()) {
          if (!action.subscribe || (markersOnly && !action.marker)) continue;
          try {
            const stop = action.subscribe(changed);
            if (typeof stop === "function") stops.push(stop);
          } catch {
            // A broken optional action leaves the row usable.
          }
        }
      };
      follow();
      const stopRegistry = registry.subscribe(() => {
        follow();
        changed();
      });
      // A marker may have changed between rendering and subscribing.
      if (markersOnly) changed();
      return () => {
        stopRegistry();
        stopActions();
      };
    },
    [registry, changes, markersOnly],
  );
}

/** Menu availability and byline visibility can differ, e.g. Save is
 * available on an unsaved message but has no bookmark to display. */
function markerKey(
  action: MessageAction,
  row: ChannelMessage,
  session: RelaySession,
) {
  if (!actionMatches(action, row, session)) return null;
  try {
    return action.markerKey
      ? (action.markerKey(row, session) ?? null)
      : action.id;
  } catch {
    return null;
  }
}

export function useMessageGrouping(registry: Actions, session: RelaySession) {
  const changes = useRef(0);
  const subscribe = useActionSubscription(registry, changes, true);
  const revision = useSyncExternalStore(
    subscribe,
    () => changes.current,
    () => 0,
  );
  const actions = registry?.snapshot();
  return useMemo(() => {
    void revision;
    const markers = actions?.filter((action) => action.marker) ?? [];
    if (!markers.length) return continuesMessageGroup;
    // Compare each action separately so two different marks with the same key
    // never collapse. Keep the existing time, minimization and author rules.
    const continues: typeof continuesMessageGroup = (
      previous,
      current,
      minimized,
    ) =>
      !!previous &&
      continuesMessageGroup(previous, current, minimized) &&
      markers.every(
        (action) =>
          markerKey(action, previous, session) ===
          markerKey(action, current, session),
      );
    return continues;
  }, [actions, revision, session]);
}
