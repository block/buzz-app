import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { NipOaAuthorization } from "../../features/host/service";
import { useIdentityNames } from "../../features/identity-names/react";
import { profileName } from "../../features/relay/profiles";
import { useProfileGeneration } from "../../features/relay/react";
import type { RelaySession } from "../../features/relay/session";
import { avatarMedia } from "../../shared/avatar-source";
import { abbreviatedPublicKey } from "../../shared/identity/public-key";
import type { AgentKeys } from "./agent-keys";
import { message } from "./fields";
import { INTEGRATION_SOURCE_TAG } from "./message-data";

type Session = RelaySession;

export type Integration = Readonly<{
  agent: string;
  /** The source profile's name; absent when the profile has none the
   * profile directory would display. */
  name: string | undefined;
  owner?: string;
}>;

export function parseIntegration(
  event: Readonly<{
    pubkey: string;
    content: string;
    tags: readonly (readonly string[])[];
  }>,
) {
  let name: string | undefined;
  try {
    const profile = JSON.parse(event.content) as {
      name?: unknown;
      display_name?: unknown;
    };
    name = profileName(profile.display_name) ?? profileName(profile.name);
  } catch {}
  return { agent: event.pubkey, name };
}

const PAGE = 200;

export async function readIntegrationSources(
  session: Pick<Session, "readRemote">,
  pages = 50,
) {
  const found: Awaited<ReturnType<Session["readRemote"]>>[number][] = [];
  const seen = new Set<string>();
  let until: number | undefined;
  for (let page = 0; page < pages; page++) {
    const events = await session.readRemote([
      {
        kinds: [0],
        "#t": [INTEGRATION_SOURCE_TAG],
        limit: PAGE,
        ...(until !== undefined && { until }),
      },
    ]);
    const fresh = events.filter((event) => !seen.has(event.id));
    for (const event of fresh) seen.add(event.id);
    found.push(...fresh);
    if (events.length < PAGE || !fresh.length) break;
    until = Math.min(...events.map((event) => event.created_at));
  }
  return found;
}

/** The latest profile of every integration sender, and of `named` agents even
 * when their profile lost the tag. */
export async function latestIntegrationSources(
  session: Pick<Session, "readRemote">,
  named: readonly string[] = [],
) {
  const events = (
    await Promise.all([
      readIntegrationSources(session),
      named.length
        ? session.readRemote([{ kinds: [0], authors: [...named], limit: 200 }])
        : [],
    ])
  ).flat();
  const latest = new Map<
    string,
    Awaited<ReturnType<typeof readIntegrationSources>>[number]
  >();
  for (const event of events)
    if ((latest.get(event.pubkey)?.created_at ?? -1) < event.created_at)
      latest.set(event.pubkey, event);
  return [...latest.values()].map(parseIntegration);
}

const noSubscribe = () => () => {};
const sortedKey = (ids: readonly (string | undefined)[]) =>
  [...new Set(ids.filter((id): id is string => !!id))].sort().join(",");

/** Verified owners of agents whose profiles the caller loads. */
export function useOwners(
  profiles: Session["profiles"],
  agents: readonly string[],
) {
  const key = sortedKey(agents);
  const owners = useSyncExternalStore(profiles.subscribe, () =>
    key
      .split(",")
      .map((agent) => profiles.owner?.(agent) ?? "")
      .join(","),
  );
  return useMemo(() => {
    const found = owners.split(",");
    return new Map(
      key.split(",").map((agent, index) => [agent, found[index] || undefined]),
    );
  }, [key, owners]);
}

export type Identity = Readonly<{
  pubkey: string;
  name: string;
  picture: string | undefined;
  agent: boolean;
}>;

/** Names and pictures identities the way the rest of the app does: names
 * through the shared resolver, falling back to the loaded profile name, the
 * caller's fallback, then an abbreviated npub; pictures from the loaded
 * profile. Reads the profiles of `ids` that aren't loaded yet, within the
 * directory's budget, reserving room for them while mounted. */
export function useIdentities(
  session: Pick<Session, "profiles" | "names" | "media">,
  ids: readonly (string | undefined)[],
) {
  const { profiles, media } = session;
  const key = sortedKey(ids);
  const generation = useProfileGeneration(profiles);
  useEffect(() => {
    void generation;
    if (!key) return;
    const wanted = key.split(",");
    const release = profiles.reserve?.(wanted.length);
    void profiles
      .ensure(wanted.slice(0, profiles.limit?.()), "background")
      .catch(() => {});
    return release;
  }, [profiles, key, generation]);
  const snapshot = useSyncExternalStore(profiles.subscribe, profiles.snapshot);
  const resolveName = useIdentityNames(session.names);
  return useCallback(
    (pubkey: string, fallback?: string, agent?: boolean): Identity => {
      const profile = snapshot.get(pubkey);
      return {
        pubkey,
        name: resolveName(
          pubkey,
          (!profile?.nameIsFallback && profile?.name) ||
            fallback ||
            (abbreviatedPublicKey(pubkey) ?? pubkey.slice(0, 8)),
        ),
        picture: avatarMedia(profile?.picture, media) || undefined,
        agent: agent ?? !!profile?.isAgent,
      };
    },
    [resolveName, snapshot, media],
  );
}

/** An owner comes only from the verified profile directory. */
export const ownerLabel = (
  viewer: string | undefined,
  owner: string | undefined,
  identity: (pubkey: string) => Identity,
) =>
  !owner
    ? "No verified owner"
    : owner === viewer
      ? "Owned by you"
      : `Owned by ${identity(owner).name}`;

/** Channel names from the channel store, including open channels the viewer
 * hasn't joined, which it looks up while mounted, as channel links do. Falls
 * back to the ID's first characters while a name is unknown or withheld. */
export function useChannelNames(
  channels: Session["channels"] | undefined,
  ids: readonly string[],
) {
  const key = sortedKey(ids);
  const answer = useSyncExternalStore(
    channels?.subscribeList ?? noSubscribe,
    () =>
      JSON.stringify([
        channels?.list().status === "ready",
        key.split(",").map((id) => {
          const reference = id ? channels?.describe?.(id) : undefined;
          return reference?.state === "found" ? reference.name : "";
        }),
      ]),
  );
  const [ready, names] = useMemo(
    () => JSON.parse(answer) as [boolean, string[]],
    [answer],
  );
  useEffect(() => {
    const refer = channels?.refer;
    if (!ready || !key || !refer) return;
    const releases = key.split(",").map((id) => refer(id));
    return () => {
      for (const release of releases) release();
    };
  }, [channels, key, ready]);
  const byId = useMemo(
    () => new Map(key.split(",").map((id, index) => [id, names[index]])),
    [key, names],
  );
  return useCallback((id: string) => byId.get(id) || id.slice(0, 8), [byId]);
}

export function useIntegrations(
  session: Session,
  extra: readonly string[] = [],
) {
  const [revision, setRevision] = useState(0);
  const [found, setFound] = useState<readonly Integration[]>();
  const [error, setError] = useState("");
  const named = sortedKey(extra);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision reads again.
  useEffect(() => {
    let live = true;
    latestIntegrationSources(session, named ? named.split(",") : []).then(
      (sources) => {
        if (!live) return;
        setFound(sources);
        setError("");
      },
      (reason) => live && setError(message(reason)),
    );
    return () => {
      live = false;
    };
  }, [session, named, revision]);
  const { profiles } = session;
  const owners = useOwners(profiles, found?.map(({ agent }) => agent) ?? []);
  useEffect(() => {
    if (found?.length)
      void profiles.ensure(found.map(({ agent }) => agent)).catch(() => {});
  }, [profiles, found]);
  const integrations = useMemo(
    () => found?.map((entry) => ({ ...entry, owner: owners.get(entry.agent) })),
    [found, owners],
  );
  return {
    integrations,
    error,
    retry() {
      setError("");
      setRevision((count) => count + 1);
    },
  };
}

// Reuse only the provider from the viewer's existing gateway reads. Opening a
// channel shouldn't fetch management URLs or depend on management access.
const providers = new WeakMap<Session, Map<string, string>>();

export function rememberProviders(
  session: Session,
  entries: readonly { source_agent: string; provider: string }[],
) {
  providers.set(
    session,
    new Map(
      entries.map(({ source_agent, provider }) => [source_agent, provider]),
    ),
  );
}

export function managedProvider(session: Session, agent: string | undefined) {
  return agent ? providers.get(session)?.get(agent) : undefined;
}

// A name can suggest a starting point for the editor and a logo. It
// tells us nothing about the sender's identity or invitation policy.
export function providerHint(name: string | undefined) {
  return /^(buildkite|github|pagerduty|datadog)\b/i
    .exec(name ?? "")?.[1]
    ?.toLowerCase();
}

export type AddPolicy = "anyone" | "owner_only" | "nobody";
export type Policy = AddPolicy | "unset" | "unknown";
type PolicyEvent = Readonly<{
  pubkey: string;
  kind: number;
  content: string;
  created_at: number;
}>;

function policyOf(event: PolicyEvent | undefined): Policy {
  if (!event) return "unset";
  try {
    const policy = JSON.parse(event.content).channel_add_policy;
    if (policy === "anyone" || policy === "owner_only" || policy === "nobody")
      return policy;
  } catch {}
  return "unknown";
}

/** Rejects when the relay can't be read. */
export async function readAddPolicy(
  session: Pick<Session, "readRemote">,
  agent: string,
  consistency?: "strong",
) {
  const events = await session.readRemote([
    {
      kinds: [10100],
      authors: [agent],
      limit: 1,
      ...(consistency && { consistency }),
    },
  ]);
  return policyOf(
    events.find((event) => event.pubkey === agent && event.kind === 10100),
  );
}

/** Saves an active sender's policy through its sign-in server, then reads back
 * what the relay holds. A server can report failure after the relay took the
 * change, so the returned policy decides; `reason` says why it isn't `next`. */
export async function saveAddPolicy(
  session: Pick<Session, "readRemote">,
  keys: Pick<AgentKeys, "attest">,
  agent: string,
  authorization: NipOaAuthorization,
  community: string,
  next: AddPolicy,
): Promise<{ policy: Policy; reason: string }> {
  // A sign-in server that doesn't know this setting reports success.
  let reason = "The community’s sign-in server didn’t save it.";
  await keys
    .attest(agent, authorization, community, next)
    .catch((failure: unknown) => {
      reason = message(failure);
    });
  const policy = await readAddPolicy(session, agent, "strong").catch(
    (failure: unknown) => {
      reason = message(failure);
      return "unknown" as const;
    },
  );
  return { policy, reason: policy === next ? "" : reason };
}

/** A hint for the selected source only. The relay decides on the actual add. */
export function useAddPolicy(
  session: Session,
  agent: string | undefined,
  revision = 0,
) {
  const [read, setRead] = useState<{ agent: string; policy: Policy }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision reads again.
  useEffect(() => {
    if (!agent) return;
    let live = true;
    const finish = (policy: Policy) => {
      if (live) setRead({ agent, policy });
    };
    readAddPolicy(session, agent).then(finish, () => finish("unknown"));
    return () => {
      live = false;
    };
  }, [session, agent, revision]);
  return read?.agent === agent ? read?.policy : undefined;
}

/** Senders whose owner offers them for reuse: only an explicit "anyone"
 * counts, since the relay also lets anyone add a sender that set nothing.
 * Undefined while reading; null when the relay can't say. */
export function useReusable(
  session: Session,
  agents: readonly string[] | undefined,
) {
  const key = agents && sortedKey(agents);
  const [read, setRead] = useState<{
    key: string;
    reusable: ReadonlySet<string> | null;
  }>();
  useEffect(() => {
    if (key === undefined) return;
    let live = true;
    const wanted = key ? key.split(",") : [];
    const readPages = async () => {
      const found: PolicyEvent[] = [];
      for (let at = 0; live && at < wanted.length; at += PAGE) {
        const authors = wanted.slice(at, at + PAGE);
        found.push(
          ...(await session.readRemote([
            { kinds: [10100], authors, limit: authors.length },
          ])),
        );
      }
      return found;
    };
    readPages().then(
      (found) => {
        if (!live) return;
        const latest = new Map<string, PolicyEvent>();
        for (const event of found)
          if (
            event.kind === 10100 &&
            (latest.get(event.pubkey)?.created_at ?? -1) < event.created_at
          )
            latest.set(event.pubkey, event);
        setRead({
          key,
          reusable: new Set(
            wanted.filter((agent) => policyOf(latest.get(agent)) === "anyone"),
          ),
        });
      },
      () => live && setRead({ key, reusable: null }),
    );
    return () => {
      live = false;
    };
  }, [session, key]);
  // Keep the last answer while the directory changes, so an open picker
  // doesn't fall back to loading.
  return read?.reusable;
}
