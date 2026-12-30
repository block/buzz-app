import { useSyncExternalStore } from "react";
import type { Agents } from "./service";

type Source = Pick<Agents, "types" | "subscribe">;

/** Whether a hosted provider has the signed-in account in the rollout of
 * first-agent onboarding, so Buzz shows its first-agent experience. Off
 * whenever no provider says so, as before the rollout. */
export function firstAgentRollout(agents: Source) {
  return agents
    .types()
    .some((type) => type.remote?.welcome?.rollout?.() === true);
}

/** Calls `listener` when `firstAgentRollout` may answer differently: when the
 * agent types or any of their providers change. */
export function subscribeFirstAgentRollout(
  agents: Source,
  listener: () => void,
) {
  let watched: ReturnType<Source["types"]> | undefined;
  let stopProviders = () => {};
  const watch = () => {
    const types = agents.types();
    if (types === watched) return;
    stopProviders();
    watched = types;
    const stops = types.flatMap((type) =>
      type.provider ? [type.provider.subscribe(listener)] : [],
    );
    stopProviders = () => {
      for (const stop of stops) stop();
    };
  };
  watch();
  const stopAgents = agents.subscribe(() => {
    watch();
    listener();
  });
  return () => {
    stopAgents();
    stopProviders();
  };
}

export function useFirstAgentRollout(agents: Source) {
  const read = () => firstAgentRollout(agents);
  return useSyncExternalStore(
    (listener) => subscribeFirstAgentRollout(agents, listener),
    read,
    read,
  );
}
