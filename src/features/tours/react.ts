import { useEffect, useSyncExternalStore } from "react";
import {
  activeModal,
  observeOverlays,
} from "../../shared/design-system/overlayLayer";
import type { TourRequest, Tours } from "./service";

const never = () => () => {};

/**
 * Whether it's this tour's turn to show. It asks for a turn while `ready`, and
 * steps aside while a modal is open. Without the tours service it never gets
 * one. Call `tours.end(key)` when the person finishes or closes it.
 */
export function useTourTurn(
  tours: Tours | undefined,
  { key, kind, priority }: TourRequest,
  ready = true,
) {
  useEffect(() => {
    if (!tours || !ready) return;
    return tours.request({ key, kind, priority });
  }, [tours, key, kind, priority, ready]);
  const turn = useSyncExternalStore(
    tours?.subscribe ?? never,
    () => tours?.current() === key,
  );
  const modal = useSyncExternalStore(
    observeOverlays,
    () => !!activeModal(document),
  );
  return turn && !modal;
}
