import { readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentStore } from "./agent-store";

/** Removes an agent: its Pi conversations first, so a failure leaves it
 * listed for `remove` to try again. Returns where another harness keeps its
 * conversations, shared with the host's other agents. */
export async function removeAgent(
  store: AgentStore,
  root: string,
  pubkey: string,
) {
  const agent = (await store.entries()).find(
    (entry) => entry.pubkey === pubkey,
  );
  if (!agent) throw new Error("No such agent on this host");
  const kept = await forgetHistory(root, pubkey, agent.tool);
  await store.remove(pubkey);
  return kept;
}

/** How long a removed agent's Pi storage gets to close before its files are
 * left in place. */
export const PI_CLOSE_MS = 60_000;

/** Deletes what a Pi agent `remove` deleted while it ran left behind, once
 * Pi has closed it and released its lock; never a lock Pi still holds. */
export async function forgetClosedPi(
  pubkey: string,
  tool: string,
  timeoutMs = PI_CLOSE_MS,
) {
  if (tool.split("/")[1] !== "pi") return;
  const deadline = Date.now() + timeoutMs;
  while ((await piFiles(pubkey, /\.sqlite\.lock$/)).length) {
    if (Date.now() >= deadline) {
      console.error(`Pi didn't close ${pubkey}; its files stay`);
      return;
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  await removePiFiles(pubkey, /\.sqlite(-wal|-shm)?$/);
}

function piDir() {
  const data = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return join(data, "buzz", "pi", "agents");
}

/** The agent's Pi files for each community it's in whose suffix matches. */
async function piFiles(pubkey: string, suffix: RegExp) {
  const own = new RegExp(`^${pubkey}(@[^/]*)?${suffix.source}`);
  const names = await readdir(piDir()).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return names.filter((name) => own.test(name));
}

async function removePiFiles(pubkey: string, suffix: RegExp) {
  for (const name of await piFiles(pubkey, suffix))
    await rm(join(piDir(), name), { recursive: true, force: true });
}

/** Deletes an agent's Pi conversations, which are its own; returns where
 * another harness keeps them. */
async function forgetHistory(root: string, pubkey: string, tool: string) {
  const data = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  switch (tool.split("/")[1]) {
    case "pi": {
      await removePiFiles(pubkey, /\.sqlite(-wal|-shm)?$/);
      return undefined;
    }
    case "claude-code":
      return join(
        process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
        "projects",
      );
    case "codex":
      return join(root, "private", "codex-home");
    case "goose":
      return process.env.GOOSE_PATH_ROOT
        ? join(process.env.GOOSE_PATH_ROOT, "data", "sessions")
        : join(data, "goose", "sessions");
    default:
      return undefined;
  }
}
