import { useEffect, useState, useSyncExternalStore } from "react";
import {
  readView,
  subscribeView,
  viewRevision,
  writeView,
} from "../../shared/view-state";

const holdKey = "channels-default-hold.v1";

/** How long Messages waits for a new member's first conversation before it
 * opens the community's default channel instead. */
export const DEFAULT_HOLD_MS = 20_000;

const freshJoinHolders = new Set<() => boolean>();

/** While on, and while `when` holds, a join that publishes a fresh profile
 * holds Messages' default channel, so whoever sets up the new member's first
 * conversation can open it first; that party releases the hold, or it runs
 * out. */
export function holdFreshJoins(when: () => boolean = () => true) {
  const holder = () => when();
  freshJoinHolders.add(holder);
  return () => void freshJoinHolders.delete(holder);
}

export const freshJoinsHeld = () =>
  [...freshJoinHolders].some((holds) => holds());

/** Until when Messages keeps from choosing a default channel for this
 * account and community, as a new member's first conversation is set up
 * elsewhere; undefined once that has passed or was released. */
export function defaultHeldUntil(scope: string, now = Date.now()) {
  const value = readView<unknown>(scope, holdKey, null);
  const until =
    value && typeof value === "object" && "until" in value
      ? value.until
      : undefined;
  return typeof until === "number" && until > now ? until : undefined;
}

/** Keeps Messages from choosing a default channel for at most `ms`. */
export function holdDefaultChannel(
  scope: string,
  ms: number,
  now = Date.now(),
) {
  return writeView(scope, holdKey, { until: now + ms });
}

export function releaseDefaultChannel(scope: string) {
  if (defaultHeldUntil(scope) !== undefined)
    writeView(scope, holdKey, { until: 0 });
}

/** Whether Messages is holding its default channel now, ending on its own
 * when the hold runs out. */
export function useDefaultChannelHeld(scope: string) {
  useSyncExternalStore(
    (listener) => subscribeView(scope, listener, holdKey),
    () => viewRevision(scope, holdKey),
  );
  const until = defaultHeldUntil(scope);
  const [, expire] = useState(0);
  useEffect(() => {
    if (until === undefined) return;
    const timer = setTimeout(
      () => expire((count) => count + 1),
      Math.max(0, until - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [until]);
  return until !== undefined;
}
