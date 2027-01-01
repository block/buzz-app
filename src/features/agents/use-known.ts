import { useMemo, useSyncExternalStore } from "react";
import type { Profile } from "../relay/contracts";
import type { ComposerSession } from "../messages/composer-session";
import { knownAgentPubkeys } from "./known";

const noSubscribe = () => () => {};
const emptyDefinitions: readonly never[] = [];
const emptyIdentities: ReturnType<
  ComposerSession["agentChoices"]["snapshot"]
>["identities"] = [];
const noIdentities = () => emptyIdentities;

/** Known agent identities alone: archive-only refreshes keep the same array
 * reference so callers that only read `identities` skip re-rendering. */
export function useAgentIdentities(
  session: Pick<ComposerSession, "agentChoices"> | undefined,
  active = true,
) {
  const subscribe =
    active && session ? session.agentChoices.subscribe : noSubscribe;
  const get =
    active && session
      ? () => session.agentChoices.snapshot().identities
      : noIdentities;
  return useSyncExternalStore(subscribe, get, get);
}

/** One display-only projection per owning surface; exact keys, never display names.
 * Subscribes to existing evidence without initiating library reads. */
export function useKnownAgentPubkeys(
  session: ComposerSession,
  profiles: ReadonlyMap<string, Profile>,
): ReadonlySet<string> {
  const identities = useAgentIdentities(session);
  return useMemo(
    () =>
      knownAgentPubkeys(profiles, {
        definitions: emptyDefinitions,
        identities,
      }),
    [profiles, identities],
  );
}
