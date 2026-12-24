import { useCallback, useSyncExternalStore } from "react";
import type { RelaySession } from "../relay/session";
import type { ChannelKit } from "./capability";
import type { KitEntry } from "./model";

type Kit = Pick<ChannelKit, "refresh" | "snapshot" | "subscribe">;

/** Reads the saved catalog for a surface that needs it. While session recovery
 * retries a failure this waits, so the surface stays in its loading state (see
 * useStalledCatalog); it throws only for a failure that retrying cannot fix.
 * `loaded` accepts records an earlier read loaded instead of waiting.
 * `wait: false` throws for any failure, for a read the person asked for. */
export async function loadCatalog(
  kit: Kit,
  { loaded = false, wait = true } = {},
): Promise<readonly KitEntry[]> {
  await kit.refresh();
  const waiting = () => {
    const { status, transient, entries } = kit.snapshot();
    return transient ? !(loaded && entries.length) : status === "loading";
  };
  if (wait && waiting())
    await new Promise<void>((resolve) => {
      const stop = kit.subscribe(() => {
        if (waiting()) return;
        stop();
        resolve();
      });
    });
  const { status, transient, entries, error } = kit.snapshot();
  if (status !== "ready" && !(wait && transient))
    throw new Error(error ?? "Workspace defaults are unavailable.");
  return entries;
}

/** The catalog's failure once session recovery has retried it for as long as
 * it stays quiet; undefined before that and once a read settles. */
export function useStalledCatalog(
  session: Pick<RelaySession, "channelKit" | "recovery"> | undefined,
) {
  const kit = session?.channelKit;
  const recovery = session?.recovery;
  const read = () => {
    const state = kit?.snapshot();
    return state?.transient && recovery?.snapshot().shown
      ? state.error
      : undefined;
  };
  return useSyncExternalStore(
    useCallback(
      (listener: () => void) => {
        const stops = [kit?.subscribe(listener), recovery?.subscribe(listener)];
        return () => {
          for (const stop of stops) stop?.();
        };
      },
      [kit, recovery],
    ),
    read,
    read,
  );
}
