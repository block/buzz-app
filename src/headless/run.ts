import { Context } from "@deepseek-ai/cordis";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as claudeCode from "../bundled/claude-code";
import * as codex from "../bundled/codex";
import * as goose from "../bundled/goose";
import * as pi from "../bundled/pi";
import type { AgentBinding } from "../features/agents/community-config";
import {
  AgentsService,
  agentRestartControls,
  connectAgent as runAsItself,
} from "../features/agents/service";
import { syncHostAutoResumes } from "../features/agents/auto-resume";
import { registerAttention } from "../features/agents/attention-command";
import { registerDiscovery } from "../features/agents/attention-discovery";
import { registerDecideTool } from "../features/decisions/agent-tool";
import type { SyncedTeam } from "../features/agents/team-config";
import { provideBundledFileWrites } from "../features/host/service";
import { bundledOwner } from "../plugins/provenance";
import { connectAgent, relayInfo } from "./agent-connection";
import { secretOf } from "./agent-control";
import { agentSigner } from "./agent-signer";
import { watchArchive } from "./archive-watch";
import { readConfig } from "./config-reader";
import { AgentStore, StoreLocked } from "./agent-store";
import { attentionOnRelay } from "./attention-storage";
import { hostDecisions } from "./decisions";
import { fileStorage } from "./file-storage";
import { fileStore } from "./file-store";
import { forgetClosedPi, forgetOwedPi } from "./history";
import { type HostedAgent, headlessNative } from "./native";
import { nodeFileWrites, nodeHost } from "./node-host";
import { postEvent } from "./profiles";
import { hostModels } from "./host-models";

/** How long an agent waits for its first config discovery before it starts. */
const FIRST_CONFIG_MS = 30_000;
/** How many agents connect at once when the host starts. */
const STARTING = 4;

/** How often a host with no agents looks for the first `pair`. */
const PAIR_POLL_MS = 1000;

/** How often a host waits again for a pair or remove to free the lock. */
const LOCK_POLL_MS = 1000;

/** Waits `ms`, or less if the host is told to stop; resolves whether it was. */
function waitOrStop(ms: number, signal: AbortSignal) {
  return new Promise<boolean>((done) => {
    if (signal.aborted) return done(true);
    const stop = () => {
      clearTimeout(waited);
      done(true);
    };
    const waited = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      done(false);
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** The agents to start, read under the host lock once any pair or remove
 * finishes, so it never reads a batch half moved in. */
async function paired(store: AgentStore, root: string, signal: AbortSignal) {
  let release: (() => Promise<void>) | undefined;
  while (!release) {
    release = await store.lock().catch((error: unknown) => {
      if (error instanceof StoreLocked) return undefined;
      throw error;
    });
    if (release) break;
    // A pair can hold the lock at its prompt for as long as it likes.
    if (await waitOrStop(LOCK_POLL_MS, signal)) return undefined;
  }
  if (signal.aborted) {
    await release();
    return undefined;
  }
  // Keys too, before the lock goes, so a `pair` can't change them meanwhile.
  return store
    .recover()
    .then(() => store.list())
    .then((grants) =>
      Promise.all(
        grants.map(async (grant) => ({
          ...grant,
          key: (
            await readFile(join(root, "agents", grant.pubkey, "key"), "utf8")
          ).trim(),
        })),
      ),
    )
    .finally(release);
}

/** Refreshes the agents list without waiting: a failed refresh is reported,
 * never left to end the host and every agent on it. */
export function refreshInBackground(service: Pick<AgentsService, "refresh">) {
  service
    .refresh()
    .catch((error) => console.warn("The agents list was not refreshed", error));
}

/** Runs every paired agent, each on its own relay connection, until SIGTERM. */
export async function run(root: string) {
  const relay = process.env.BUZZ_RELAY_URL;
  if (!relay) throw new Error("Set BUZZ_RELAY_URL to the community's relay");
  const store = new AgentStore(root);
  const stop = new AbortController();
  const { signal } = stop;
  const stopping = new Promise<void>((resolve) =>
    signal.addEventListener("abort", () => resolve(), { once: true }),
  );
  process.once("SIGTERM", () => stop.abort());
  process.once("SIGINT", () => stop.abort());
  let grants = await paired(store, root, signal);
  // Pi files a stop left owed, in the background: they never hold up a start,
  // and an empty host still finishes them.
  void forgetOwedPi(root).catch((error) =>
    console.error(`Could not finish removing Pi files: ${String(error)}`),
  );
  if (grants && !grants.length) {
    // A new container: `pair` runs beside this, so stay up until it does.
    console.log("No agents on this host yet: run `pair`, and they start here");
    while (grants && !grants.length) {
      if (await waitOrStop(PAIR_POLL_MS, signal)) return;
      // Unlocked, so `pair` never finds the host busy; a hit reads again
      // under the lock.
      if ((await store.list()).length)
        grants = await paired(store, root, signal);
    }
  }
  if (!grants) return;
  let agents: HostedAgent[] = grants.map((grant) => ({ ...grant, relay }));
  /** Every agent this host has started or skipped, so a later check never
   * starts one twice, even one that failed to connect. */
  const seen = new Set(agents.map((agent) => agent.pubkey));
  const owner = agents[0]?.auth[1] ?? "";
  const ctx = new Context();
  ctx.provide("pluginStatus", {
    isActive: () => true,
    promptSections: () => undefined,
    on: () => true,
    subscribe: () => () => {},
    settled: () => true,
  });
  // Presence takes a Web Lock per community, which Node may lack; this one
  // process is the only publisher for each agent.
  if (!navigator.locks)
    Object.defineProperty(navigator, "locks", {
      value: {
        request: (_name: string, _options: unknown, run: () => unknown) =>
          run(),
      },
    });
  globalThis.localStorage ??= fileStorage(join(root, "local-storage.json"));
  const host = nodeHost(root);
  provideBundledFileWrites(host, nodeFileWrites);
  ctx.provide("host", host);
  // No settings page or navigation here; the agents service brings its own
  // agent protection.
  ctx.provide("settingsCards", {
    has: () => false,
    register: () => () => {},
  });
  ctx.provide("navigation", { open: () => {}, dismiss: () => {} });
  const native = headlessNative(() => agents, root);
  const decisions = hostDecisions(ctx, relay);
  console.log(
    decisions
      ? "Decisions: Jev with BUZZ_TYPESAFE_API_KEY"
      : "Decisions: off; message watch classifiers let matching messages through",
  );
  const state = fileStore(join(root, "state.json"));
  // A relay that never answers mustn't hold a stop past the grace period.
  const info = await relayInfo(relay, signal).catch((error: unknown) => {
    if (signal.aborted) return undefined;
    throw error;
  });
  if (!info) return;
  const toRelay = async (added: readonly HostedAgent[]) => {
    const { supported, kept } = await attentionOnRelay(
      state,
      added.map((agent) => agent.pubkey),
      info,
    );
    for (const pubkey of kept)
      console.log(
        `${added.find((agent) => agent.pubkey === pubkey)?.name}'s attention stays on this host: it has watches here, which its owner moves to the relay`,
      );
    return supported;
  };
  const onRelay = await toRelay(agents);
  if (!onRelay)
    console.log(
      "This relay doesn't support attention on the relay; agents keep theirs on this host, and attention already on the relay doesn't run",
    );
  /** Each agent's config reader binding, by pubkey. */
  const bindings = new Map<string, () => AgentBinding>();
  // Off unless the operator opts in, as the desktop's setting is.
  const resumes = await syncHostAutoResumes(
    state,
    process.env.BUZZ_AGENT_HOST_AUTO_RESUME,
  );
  const service = new AgentsService(
    ctx,
    // No owner session here: each agent connects as itself below.
    {
      snapshot: () => ({ viewer: owner, selected: undefined }) as never,
      subscribe: () => () => {},
      open: () => undefined,
    },
    native,
    state,
    () => Promise.reject(new Error("Agents are paired from the Buzz app")),
    undefined,
    decisions,
    (agent) => bindings.get(agent.pubkey)?.() ?? {},
  );
  const models = hostModels(() => service.types());

  const config = service.headlessConfig();
  /** The teams each agent found; the owner's teams are all of them. */
  const found = new Map<string, readonly SyncedTeam[]>();
  const teamsFound = (community: string) => {
    const teams = new Map<string, SyncedTeam>();
    for (const team of [...found.values()].flat()) {
      const had = teams.get(team.id);
      teams.set(
        team.id,
        had
          ? {
              ...team,
              members: [...new Set([...had.members, ...team.members])],
            }
          : team,
      );
    }
    config.setTeams(owner, community, [...teams.values()]);
  };
  await service.refresh();
  // Attention runs only while a plugin controls it, as the Attention plugin
  // does on the desktop: watches, timers and their tools for every harness.
  ctx
    .extend({ pluginOwner: bundledOwner({ id: "buzz.watching" }) } as never)
    .plugin({
      name: "buzz.watching",
      inject: ["agents"],
      apply: (scope: Context) => scope.agents.controlAttention(),
    });
  // Command watches and source discovery, as the desktop's Agents plugin
  // adds them; protected agents still refuse commands.
  ctx
    .extend({ pluginOwner: bundledOwner({ id: "buzz.agents" }) } as never)
    .plugin({
      name: "buzz.agents-attention",
      inject: ["agents"],
      apply: (scope: Context) => {
        registerAttention(scope);
        registerDiscovery(scope.agents);
      },
    });
  if (decisions)
    ctx
      .extend({ pluginOwner: bundledOwner({ id: "buzz.agents" }) } as never)
      .plugin({
        name: "buzz.decisions-tool",
        inject: ["agents", "decisions"],
        apply: (scope: Context) =>
          registerDecideTool(scope.agents, scope.decisions),
      });
  for (const [id, harness] of [
    ["buzz.goose", goose],
    ["buzz.codex", codex],
    ["buzz.claude-code", claudeCode],

    ["buzz.pi", pi],
  ] as const)
    ctx
      .extend({ pluginOwner: bundledOwner({ id }) } as never)
      .plugin({ name: id, inject: harness.inject, apply: harness.apply });
  await new Promise((done) => setTimeout(done));
  const loaded = service.types().map((type) => type.key);
  console.log(`Harnesses: ${loaded.join(", ") || "none"}`);
  const start = async (agent: HostedAgent) => {
    const secret = secretOf(agent.key);
    const signer = agentSigner(secret, agent.auth);
    const live = await connectAgent(signer, relay);
    const community = config.home({ pubkey: agent.pubkey, relay });
    /** Its name as its profile now gives it. */
    let name = agent.name;
    const reader = readConfig({
      models: () => models(agent.tool),
      session: live.session,
      agent: agent.pubkey,
      owner,
      community,
      store: config.store,
      syncsSettings: !!service.types().find((type) => type.key === agent.tool)
        ?.syncedSettings,
      teams: (teams) => {
        found.set(agent.pubkey, teams);
        teamsFound(community);
      },
      changed: () => refreshInBackground(service),
      publishProfile: async (content, after) => {
        await postEvent(signer, live.origin, {
          kind: 0,
          content: JSON.stringify(content),
          created_at: Math.max(Math.floor(Date.now() / 1000), after + 1),
          tags: [],
        });
      },
      // The listing's name, even when the profile already has it: after a
      // restart the stored one is the name it was paired with.
      named: (next) => {
        if (next === name) return;
        name = next;
        // What the service lists, as team rosters, follows it too.
        agents = agents.map((item) =>
          item.pubkey === agent.pubkey ? { ...item, name } : item,
        );
        refreshInBackground(service);
      },
    });
    bindings.set(agent.pubkey, reader.binding);
    // Its first mention waits for its synced config, but a relay slow to
    // answer doesn't keep it offline.
    let waited: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        reader.ready,
        new Promise((done) => (waited = setTimeout(done, FIRST_CONFIG_MS))),
      ]);
    } finally {
      clearTimeout(waited);
    }
    console.log(`${name} (${agent.tool}) is connected`);
    const stop = runAsItself(
      service,
      { key: agent.pubkey, owner, pubkey: agent.pubkey },
      {
        ...live,
        memoryListing: native.memoryListing(agent.pubkey),
        attentionSupported: onRelay,
        recoverMentions: true,
      },
    );
    let stopped: Promise<void> | undefined;
    const shutdown = () => {
      stopped ??= (async () => {
        stopWatch();
        reader.stop();
        bindings.delete(agent.pubkey);
        stop();
        await live.dispose();
      })();
      return stopped;
    };
    const stopWatch = watchArchive(
      live.session.archives,
      agent.pubkey,
      async () => {
        console.log(`${name} was removed from the community; stopping it`);
        found.delete(agent.pubkey);
        teamsFound(community);
        agents = agents.filter((item) => item.pubkey !== agent.pubkey);
        // Marked at once, not after the offline grace, so a restart meanwhile
        // can't start it; it stops even when the mark fails.
        const closing = shutdown();
        const retired = await store.retire(agent.pubkey).catch((error) => {
          console.error(
            `${name} could not be marked removed: ${String(error)}`,
          );
          return true;
        });
        await closing;
        await service.refresh();
        // `remove` deleted it while Pi still ran, which can leave files behind.
        if (!retired) await forgetClosedPi(root, agent.pubkey, agent.tool);
      },
    );
    return shutdown;
  };
  // A few agents connect at a time, and one that can't doesn't stop the others.
  const stops: (() => Promise<void>)[] = [];
  const queue = [...agents];
  let ending = false;
  let connecting = 0;
  const starter = async () => {
    connecting++;
    for (let agent = queue.shift(); agent; agent = queue.shift()) {
      const { name } = agent;
      await start(agent).then(
        // One still connecting when the host stopped stops as it connects.
        (stop) => void (ending ? stop() : stops.push(stop)),
        (error) => console.error(`${name} could not connect: ${String(error)}`),
      );
    }
    connecting--;
  };
  const startQueued = () => {
    while (connecting < STARTING && queue.length > 0) void starter();
  };
  startQueued();
  /** Starts agents paired since the host started, beside the running ones. */
  const addPaired = async () => {
    // Unlocked, so `pair` never finds the host busy; a hit reads again
    // under the lock.
    if ((await store.list()).every((grant) => seen.has(grant.pubkey))) return;
    const fresh = (await paired(store, root, signal))?.filter(
      (grant) => !seen.has(grant.pubkey),
    );
    if (!fresh?.length || signal.aborted) return;
    const added: HostedAgent[] = [];
    for (const grant of fresh)
      if (grant.auth[1] === owner) added.push({ ...grant, relay });
      else {
        seen.add(grant.pubkey);
        console.log(
          `${grant.name} belongs to another owner: restart \`run\` to start it`,
        );
      }
    if (!added.length) return;
    await toRelay(added);
    config.adopt(added.map((agent) => agent.pubkey));
    // Appended, so the running agents and their turns carry on; a retry
    // after a failed refresh doesn't add them twice.
    agents = [
      ...agents,
      ...added.filter(
        (agent) => !agents.some((had) => had.pubkey === agent.pubkey),
      ),
    ];
    await service.refresh();
    if (signal.aborted) return;
    // Seen once queued, so a failed setup above is tried again next pass.
    for (const agent of added) seen.add(agent.pubkey);
    queue.push(...added);
    startQueued();
  };
  void (async () => {
    // A slow start never holds up the next check.
    while (!(await waitOrStop(PAIR_POLL_MS, signal)))
      await addPaired().catch((error) =>
        console.error(`Could not start newly paired agents: ${String(error)}`),
      );
  })();
  // A stop doesn't wait for agents still connecting, whose first config can
  // take longer than a container's grace period.
  await stopping;
  ending = true;
  queue.length = 0;
  // Stopping the host interrupts its turns rather than ending them.
  agentRestartControls(service).stopping(resumes);
  await Promise.all(stops.map((stop) => stop()));
  await ctx.fiber.dispose();
}
