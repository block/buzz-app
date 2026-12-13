import { isStableArray } from "../../shared/freeze-array.ts";
import { scopeKeys, type NamingIdentity } from "./policy";
import type { NameProvider, NameSource, NamingPolicy } from "./service";
import type { LocalAgents } from "../agents/local";
import { relayOrigin } from "../communities/destination";
import { archiveHides } from "../relay/identity-archives";

function sameCommunity(left: string, right: string) {
  try {
    return relayOrigin(left) === relayOrigin(right);
  } catch {
    return false;
  }
}

// The unscoped labels that still compare archived identities with everyone.
const EVERYONE = "\0everyone";

// A stable candidate array (frozen or published through publishStable), such as
// a channel's member list, never changes, so its normalized scope is kept
// instead of sorting and joining it per lookup.
const normalized = new WeakMap<
  readonly string[],
  { selected: ReadonlySet<string>; selection: readonly string[]; id: string }
>();
function normalize(candidates: readonly string[]) {
  let scope = normalized.get(candidates);
  if (!scope) {
    const selected = new Set(candidates.map((key) => key.toLowerCase()));
    const selection = [...selected].sort();
    scope = { selected, selection, id: selection.join(":") };
    if (isStableArray(candidates)) normalized.set(candidates, scope);
  }
  return scope;
}

/** Local agent names win only in their community. Names never grant control. */
export function createNameProvider(
  policy: NamingPolicy,
  local?: LocalAgents,
): NameProvider {
  let base:
    | {
        inputs: readonly unknown[];
        names: Map<string, string>;
        identities: Map<string, NamingIdentity>;
        // Archived identities: unscoped, they stop competing for live names.
        archived: ReadonlySet<string>;
        // Unscoped, the identities that still compete, when any are archived.
        competing: readonly string[] | undefined;
        // Recently used scopes (LRU), so a hot scope survives interleaved lookups
        // and a sidebar pass over every DM's participants hits on the next pass.
        scopes: Map<
          string | undefined,
          {
            facts: string | undefined;
            labels: ReturnType<NamingPolicy["resolve"]>;
          }
        >;
        // Recently used scopes' labels for historical keys outside them (LRU).
        // A view can show many, so they stay out of the scope LRU above.
        outsiders: Map<
          string | undefined,
          {
            facts: string | undefined;
            labels: Map<
              string,
              ReturnType<ReturnType<NamingPolicy["resolve"]>["get"]>
            >;
            // The scope's keys with a name: those without one cannot label
            // or collide, so an outside lookup does not pay for them.
            named?: readonly string[];
          }
        >;
      }
    | undefined;
  // Archive rereads publish equal lists as new arrays; compare their content.
  let archivedList: readonly string[] | undefined;
  let archivedId = "";
  const current = (source: NameSource) => {
    const native = local?.snapshot();
    const relayUrl = source.relayUrl;
    const library = source.agentLibrary.snapshot();
    const profiles = source.profiles.snapshot();
    const list = source.archives?.snapshot().archived;
    if (list !== archivedList) {
      archivedList = list;
      archivedId = [...(list ?? [])].sort().join(":");
    }
    const inputs = [
      library,
      native,
      profiles,
      relayUrl,
      source.viewer,
      archivedId,
    ];
    if (base && inputs.every((input, index) => input === base?.inputs[index]))
      return base;
    const names = new Map<string, string>();
    if (library.status === "ready") {
      for (const row of library.identities) {
        const key = row.pubkey.toLowerCase();
        if (!names.has(key)) {
          const profile = profiles.get(key);
          const profileName = profile?.nameIsFallback
            ? undefined
            : profile?.name.trim();
          names.set(
            key,
            // A signed public agent profile is the cross-client name source. The
            // host's saved-library alias remains a fallback; same-community
            // native settings still override it below.
            profile?.isAgent && profileName
              ? profileName
              : row.name.trim() || profileName || "Agent",
          );
        }
      }
    }
    if (relayUrl && native?.status === "ready") {
      const seen = new Set<string>();
      for (const agent of native.agents) {
        const key = agent.pubkey.toLowerCase();
        if (seen.has(key) || !sameCommunity(agent.relayUrl, relayUrl)) continue;
        seen.add(key);
        const name = agent.name.trim();
        if (name) names.set(key, name);
      }
    }
    const identities = new Map<string, NamingIdentity>(
      [...profiles]
        .filter(([, profile]) => !profile.nameIsFallback)
        .map(([pubkey, profile]) => [pubkey, { pubkey, ...profile }]),
    );
    for (const [pubkey, name] of names) {
      identities.set(pubkey, {
        ...profiles.get(pubkey),
        pubkey,
        name,
        isAgent: true,
      });
    }
    const archived = new Set<string>();
    if (archivedId)
      for (const key of identities.keys())
        if (archiveHides(source.archives, key, source.viewer?.toLowerCase()))
          archived.add(key);
    base = {
      inputs,
      names,
      identities,
      archived,
      competing: archived.size
        ? [...identities.keys()].filter((key) => !archived.has(key))
        : undefined,
      scopes: new Map(),
      outsiders: new Map(),
    };
    return base;
  };
  const resolveLabels = (
    source: NameSource,
    selection: readonly string[] | undefined,
    displayFacts: readonly NamingIdentity[] | undefined,
    everyone = false,
  ) => {
    const { identities, competing } = current(source);
    // View-local labels (authored draft text or cross-community management rows)
    // supplement display facts only; they never select recipients or grant control.
    const displayed = (displayFacts ?? []).map((fact) => {
      const key = fact.pubkey.toLowerCase();
      return {
        ...source.profiles.snapshot().get(key),
        ...identities.get(key),
        ...fact,
        pubkey: key,
      };
    });
    const displayedKeys = new Set(displayed.map((fact) => fact.pubkey));
    // A scope only labels its selection and its agents' owners. Look those up
    // instead of passing every cached identity, so a scope costs its own size
    // rather than the whole profile cache.
    let rows: Iterable<NamingIdentity> = identities.values();
    if (selection) {
      const facts = new Map<string, NamingIdentity[]>();
      for (const fact of displayed)
        facts.set(fact.pubkey, [...(facts.get(fact.pubkey) ?? []), fact]);
      const keys = scopeKeys(selection, (key) => {
        const row = identities.get(key);
        return [...(row ? [row] : []), ...(facts.get(key) ?? [])];
      });
      rows = [...keys].flatMap((key) => {
        const row = identities.get(key);
        return row ? [row] : [];
      });
    }
    return policy.resolve(
      [
        ...[...rows].filter((row) => !displayedKeys.has(row.pubkey)),
        ...displayed,
      ],
      source.viewer,
      // Unscoped, archived identities only supply their agents' owner names.
      selection ??
        (everyone || !competing ? undefined : [...competing, ...displayedKeys]),
    );
  };
  const labels = (
    source: NameSource,
    selection: readonly string[] | undefined,
    id: string | undefined,
    displayFacts: readonly NamingIdentity[] | undefined,
    facts: string | undefined,
    everyone = false,
  ) => {
    const { scopes } = current(source);
    const cached = scopes.get(id);
    if (cached && cached.facts === facts) {
      scopes.delete(id);
      scopes.set(id, cached);
      return cached.labels;
    }
    const resolved = resolveLabels(source, selection, displayFacts, everyone);
    scopes.delete(id);
    if (scopes.size >= 256) scopes.delete(scopes.keys().next().value);
    scopes.set(id, { facts, labels: resolved });
    return resolved;
  };
  return {
    id: policy.id,
    ...(local ? { subscribe: local.subscribe } : {}),
    activate(source) {
      return source.agentLibrary.retain();
    },
    scope(source, candidates, displayFacts) {
      const { selected, selection, id } =
        (candidates && normalize(candidates)) ?? {};
      // Views rebuild equal display facts on every render, so scopes compare
      // the fields that naming reads.
      const facts =
        displayFacts &&
        JSON.stringify(
          displayFacts.map((fact) => [
            fact.pubkey,
            fact.name,
            fact.isAgent,
            fact.ownerPubkey,
          ]),
        );
      // Include the requested identity even for historical non-member references.
      const outside = (selected: ReadonlySet<string>, key: string) => {
        const { outsiders } = current(source);
        let scoped = outsiders.get(id);
        outsiders.delete(id);
        if (!scoped || scoped.facts !== facts) {
          scoped = { facts, labels: new Map() };
          if (outsiders.size >= 8)
            outsiders.delete(outsiders.keys().next().value);
        }
        outsiders.set(id, scoped);
        if (!scoped.labels.has(key)) {
          if (!scoped.named) {
            const { identities } = current(source);
            const shown = new Set(
              displayFacts?.map((fact) => fact.pubkey.toLowerCase()),
            );
            scoped.named = [...selected].filter(
              (member) => identities.has(member) || shown.has(member),
            );
          }
          scoped.labels.set(
            key,
            resolveLabels(source, [...scoped.named, key], displayFacts).get(
              key,
            ),
          );
        }
        return scoped.labels.get(key);
      };
      return (pubkey) => {
        const key = pubkey.toLowerCase();
        const label =
          selected && !selected.has(key)
            ? outside(selected, key)
            : !selected && current(source).archived.has(key)
              ? // An archived identity is still told apart from its namesakes.
                labels(
                  source,
                  undefined,
                  EVERYONE,
                  displayFacts,
                  facts,
                  true,
                ).get(key)
              : labels(source, selection, id, displayFacts, facts).get(key);
        if (label) return label;
        const name = current(source).names.get(key);
        return name ? { name } : undefined;
      };
    },
  };
}
