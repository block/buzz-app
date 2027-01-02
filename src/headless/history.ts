import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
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
  // A running host may still have it open: the next start finishes it.
  if (agent.tool.split("/")[1] === "pi") {
    await mkdir(join(root, OWED), { recursive: true });
    await writeFile(join(root, OWED, pubkey), "");
  }
  const kept = await forgetHistory(root, pubkey, agent.tool);
  await store.remove(pubkey);
  return kept;
}

/** How long a removed agent's Pi storage gets to close before its files are
 * left in place, for the next start to try again. */
export const PI_CLOSE_MS = 60_000;
/** Pi refreshes a held lock well within this; at a start, an older one is
 * the old host's. */
const PI_STALE_MS = 30_000;
/** Where `remove` notes the Pi agents whose leftovers are still owed. */
const OWED = ".pi-cleanup";

/** Deletes what a Pi agent `remove` deleted while it ran left behind, once
 * Pi has closed it; never a lock a live Pi holds. Clears the note `remove`
 * left, so a stop meanwhile only defers it to the next start. A running host
 * waits for the lock to go, however old: a Pi that slept still holds it. Only
 * a start, with the old host gone, passes `staleMs` to take an old lock as a
 * dead host's. */
export async function forgetClosedPi(
  root: string,
  pubkey: string,
  tool: string,
  timeoutMs = PI_CLOSE_MS,
  staleMs = Infinity,
) {
  if (tool.split("/")[1] !== "pi") return;
  const deadline = Date.now() + timeoutMs;
  while (await piLocked(pubkey, staleMs)) {
    if (Date.now() >= deadline) {
      console.error(
        `Pi didn't close ${pubkey}; its files stay until the next start`,
      );
      return;
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  await removePiFiles(pubkey, /\.sqlite(-wal|-shm|\.lock)?$/);
  await rm(join(root, OWED, pubkey), { force: true });
}

/** Finishes the Pi cleanups a stopped host still owed: only for an agent
 * whose key is gone, since a failed `remove` leaves the agent paired. A
 * marker that can't be settled stays for the next start. */
export async function forgetOwedPi(root: string) {
  const owed = await readdir(join(root, OWED)).catch(() => []);
  for (const pubkey of owed)
    try {
      const paired = await stat(join(root, "agents", pubkey, "key")).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return false;
          throw error;
        },
      );
      if (!paired)
        await forgetClosedPi(
          root,
          pubkey,
          "buzz.pi/pi",
          PI_CLOSE_MS,
          PI_STALE_MS,
        );
    } catch (error) {
      console.error(`Could not finish removing ${pubkey}'s Pi files`, error);
    }
}

/** Whether a Pi still holds one of the agent's locks: any lock but one
 * older than `staleMs`. Only a missing lock is unlocked. */
async function piLocked(pubkey: string, staleMs: number) {
  for (const name of await piFiles(pubkey, /\.sqlite\.lock$/)) {
    const held = await stat(join(piDir(), name)).then(
      (lock) => Date.now() - lock.mtimeMs < staleMs,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
    if (held) return true;
  }
  return false;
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
