import {
  subscribeView,
  viewRevision,
  writeView,
} from "../../shared/view-state";

const KEY = "agents-provider-named.v1";
const parsed = new Map<string, readonly string[]>();

/** The hosted agents shown under the name their provider publishes in their
 * profile, rather than the one saved in their listing. A device-local choice,
 * made for an agent the provider renames for its owner. */
export function providerNamed(scope: string): readonly string[] {
  const revision = viewRevision(scope, KEY);
  if (!revision) return [];
  const key = JSON.stringify([scope, revision]);
  let agents = parsed.get(key);
  if (!agents) {
    try {
      const value: unknown = JSON.parse(revision);
      agents = Array.isArray(value)
        ? value.filter((item) => typeof item === "string")
        : [];
    } catch {
      agents = [];
    }
    parsed.clear();
    parsed.set(key, agents);
  }
  return agents;
}

/** Shows `agent` under its provider's published name from now on. */
export function followProviderName(scope: string, agent: string) {
  const agents = providerNamed(scope);
  if (!agents.includes(agent)) writeView(scope, KEY, [...agents, agent]);
}

export const subscribeProviderNamed = (scope: string, listener: () => void) =>
  typeof window === "undefined"
    ? () => {}
    : subscribeView(scope, listener, KEY);
