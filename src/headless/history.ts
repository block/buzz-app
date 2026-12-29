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

/** Deletes an agent's Pi conversations, which are its own; returns where
 * another harness keeps them. */
async function forgetHistory(root: string, pubkey: string, tool: string) {
  const data = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  switch (tool.split("/")[1]) {
    case "pi": {
      // Its storage for each community it's in, with SQLite's -wal and -shm.
      const dir = join(data, "buzz", "pi", "agents");
      const own = new RegExp(`^${pubkey}(@[^/]*)?\\.sqlite(-wal|-shm)?$`);
      const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      for (const name of names)
        if (own.test(name)) await rm(join(dir, name), { force: true });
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
