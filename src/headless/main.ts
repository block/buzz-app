import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { createInterface } from "node:readline/promises";
import { nip19 } from "nostr-tools";
import { communityDestination } from "../features/communities/destination";
import { AgentStore, RollbackFailed } from "./agent-store";
import {
  dataRoot,
  hostEnvFile,
  install as installService,
  loadHostEnv,
  type ServiceTarget,
  uninstall as uninstallService,
} from "./login-service";
import { toolStatus } from "./node-host";
import { acceptBatch } from "./profiles";
import { pairAsTarget, parsePairingLink } from "./nip-ab";
import { readPairingPayload } from "./pairing-payload";

// `buzz-agent-host`: runs a Buzz owner's agents on a server, each connected to
// its community as itself. `pair` receives agents from the owner's app over
// NIP-AB; `run` runs them; `status` lists them; `remove` deletes one;
// `install` keeps `run` going as a service of the signed-in person.

const USAGE = `Usage:
  buzz-agent-host pair '<nostrpair://… link from the Buzz app>'
  buzz-agent-host run
  buzz-agent-host status
  buzz-agent-host remove <agent npub or hex pubkey>
  buzz-agent-host install
  buzz-agent-host uninstall

install starts \`run\` now and at every login, as a systemd user service on
Linux or a launchd agent on macOS; run it again after pairing more agents.

Agents and their keys live in $BUZZ_AGENT_HOST_DATA (by default your own
data folder; /data in the container image). BUZZ_RELAY_URL and the agent
tools' credentials can be set in host.env there.`;

const root = dataRoot(process.env, process.platform, homedir());

async function pair(link: string | undefined) {
  if (!link) throw new Error(USAGE);
  const parsed = parsePairingLink(link);
  // The payload names no community: the agents join this one.
  const relay = process.env.BUZZ_RELAY_URL;
  if (!relay) throw new Error("Set BUZZ_RELAY_URL to the community's relay");
  const origin = communityDestination(relay).url;
  const store = new AgentStore(root);
  // Before the code, so a busy host fails fast.
  await locked(store, async () => {
    const stored = await pairAsTarget(parsed, {
      async confirm(code) {
        const prompt = createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        const answer = await prompt.question(
          `Does the Buzz app show ${code}? [y/N] `,
        );
        prompt.close();
        return /^y(es)?$/i.test(answer.trim());
      },
      async receive(message) {
        try {
          await acceptBatch(await readPairingPayload(message), store, origin);
          return true;
        } catch (error) {
          if (error instanceof RollbackFailed) {
            return undefined;
          }
          console.error(`Not added: ${(error as Error).message}`);
          return false;
        }
      },
    });
    if (stored === undefined)
      throw new Error(
        "A failed add couldn't be undone; check: buzz-agent-host status",
      );
    if (!stored) throw new Error("No agents were added");
    console.log("Agents added. Start them with: buzz-agent-host run");
  });
}

/** Runs `work` holding the host lock, which Ctrl+C or SIGTERM frees too,
 * once the store is recovered from any interrupted save. */
async function locked(store: AgentStore, work: () => Promise<void>) {
  const release = await store.lock();
  const interrupted = () => void release().finally(() => process.exit(130));
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  try {
    await store.recover();
    await work();
  } finally {
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
    await release();
  }
}

async function status() {
  const agents = await new AgentStore(root).entries();
  if (!agents.length) return console.log("No agents on this host.");
  const tools = new Map<string, Promise<string>>();
  for (const agent of agents) {
    const id =
      agent.tool.split("/")[1] === "claude-code"
        ? "claude"
        : (agent.tool.split("/")[1] ?? "");
    if (!tools.has(agent.tool)) tools.set(agent.tool, toolStatus(id));
    const state = agent.removed ? "removed" : await tools.get(agent.tool);
    console.log(`${agent.pubkey}  ${agent.tool}  ${agent.name}  (${state})`);
  }
}

/** An agent's hex pubkey, from hex or `npub1…`. */
function pubkeyOf(argument: string | undefined) {
  if (argument?.startsWith("npub1")) {
    try {
      const decoded = nip19.decode(argument as `npub1${string}`);
      return decoded.type === "npub" ? decoded.data : undefined;
    } catch {
      return undefined;
    }
  }
  return argument && /^[0-9a-f]{64}$/.test(argument) ? argument : undefined;
}

async function remove(argument: string | undefined) {
  const pubkey = pubkeyOf(argument);
  if (!pubkey) throw new Error(USAGE);
  const store = new AgentStore(root);
  await locked(store, async () => {
    if (!(await store.entries()).some((agent) => agent.pubkey === pubkey))
      throw new Error("No such agent on this host");
    await store.remove(pubkey);
    console.log("Removed. Restart `run` to stop it if it's running.");
  });
}

/** This host as a service of the person running the command. */
const serviceTarget = (): ServiceTarget => ({
  os: process.platform,
  home: homedir(),
  uid: userInfo().uid,
  configHome: process.env.XDG_CONFIG_HOME,
  node: process.execPath,
  script: realpathSync(process.argv[1] ?? ""),
  root,
  path: process.env.PATH ?? "",
});
const command = ([program = "", ...args]: readonly string[]) =>
  new Promise<void>((done, fail) =>
    execFile(program, args, (error, _stdout, stderr) =>
      error ? fail(new Error(stderr.trim() || error.message)) : done(),
    ),
  );

async function install() {
  const relay = process.env.BUZZ_RELAY_URL;
  if (!relay) throw new Error("Set BUZZ_RELAY_URL to the community's relay");
  // A host with no agents exits, and the service would restart it forever.
  if (!(await new AgentStore(root).list()).length)
    throw new Error("No agents on this host: run `pair` first");
  const made = await installService(serviceTarget(), relay, command);
  console.log(
    `The host now runs in the background and starts at every login (${made.file}).
Its settings are in ${hostEnvFile(root)}.
Its output: ${made.logs}`,
  );
  if (process.platform === "linux")
    console.log(
      "To start it when this computer starts, before anyone logs in: loginctl enable-linger",
    );
}

async function uninstall() {
  const made = await uninstallService(serviceTarget(), command);
  console.log(
    `The host no longer runs in the background (${made.file} removed). Its agents and keys are still in ${root}.`,
  );
}

async function main([command, argument]: readonly string[]) {
  await loadHostEnv(root, process.env);
  switch (command) {
    case "pair":
      return pair(argument);
    case "run":
      return (await import("./run")).run(root);
    case "status":
      return status();
    case "remove":
      return remove(argument);
    case "install":
      return install();
    case "uninstall":
      return uninstall();
    default:
      throw new Error(USAGE);
  }
}

main(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
