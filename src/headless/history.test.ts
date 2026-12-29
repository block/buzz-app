// @vitest-environment node
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentStore } from "./agent-store";
import { forgetClosedPi, removeAgent } from "./history";

const pubkey = "b".repeat(64);
const other = "c".repeat(64);
const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

/** A store holding one agent of `tool`. */
const storeOf = (tool: string) => {
  const remove = vi.fn(async () => {});
  const store = {
    entries: async () => [
      { pubkey, tool, name: "A", auth: [], removed: false },
    ],
    remove,
  } as unknown as AgentStore;
  return { store, remove };
};

const piFolder = async () => {
  const data = await mkdtemp(join(tmpdir(), "history-"));
  process.env.XDG_DATA_HOME = data;
  const dir = join(data, "buzz", "pi", "agents");
  await mkdir(dir, { recursive: true });
  return dir;
};

it("test_removing_a_pi_agent_deletes_only_its_own_databases", async () => {
  const dir = await piFolder();
  for (const name of [
    `${pubkey}.sqlite`,
    `${pubkey}.sqlite-wal`,
    `${pubkey}.sqlite-shm`,
    `${pubkey}@relay.test.sqlite`,
    `${other}.sqlite`,
    `${other}.sqlite-wal`,
  ])
    await writeFile(join(dir, name), "");
  const { store, remove } = storeOf("buzz.pi/pi");
  expect(await removeAgent(store, "/data", pubkey)).toBeUndefined();
  expect(remove).toHaveBeenCalledWith(pubkey);
  expect((await readdir(dir)).sort()).toEqual([
    `${other}.sqlite`,
    `${other}.sqlite-wal`,
  ]);
});

it("test_a_pi_cleanup_that_fails_leaves_the_agent_listed_to_remove_again", async () => {
  const dir = await piFolder();
  await writeFile(join(dir, `${pubkey}.sqlite`), "");
  await chmod(dir, 0o000);
  const { store, remove } = storeOf("buzz.pi/pi");
  try {
    await expect(removeAgent(store, "/data", pubkey)).rejects.toThrow();
  } finally {
    await chmod(dir, 0o700);
  }
  expect(remove).not.toHaveBeenCalled();
});

it("test_removing_another_harness_agent_says_where_its_conversations_stay", async () => {
  expect(
    await removeAgent(storeOf("buzz.codex/codex").store, "/data", pubkey),
  ).toBe("/data/private/codex-home");
  process.env.CLAUDE_CONFIG_DIR = "/data/claude";
  expect(
    await removeAgent(
      storeOf("buzz.claude-code/claude-code").store,
      "/data",
      pubkey,
    ),
  ).toBe("/data/claude/projects");
});

it("test_a_removed_pi_agents_leftovers_wait_for_pi_to_release_its_lock", async () => {
  const dir = await piFolder();
  for (const name of [
    `${pubkey}.sqlite`,
    `${pubkey}.sqlite-wal`,
    `${other}.sqlite`,
  ])
    await writeFile(join(dir, name), "");
  await mkdir(join(dir, `${pubkey}.sqlite.lock`));
  const forgetting = forgetClosedPi(pubkey, "buzz.pi/pi");
  await new Promise((done) => setTimeout(done, 500));
  // Pi still holds it: nothing is deleted, the lock least of all.
  expect((await readdir(dir)).sort()).toEqual(
    [
      `${pubkey}.sqlite`,
      `${pubkey}.sqlite-wal`,
      `${pubkey}.sqlite.lock`,
      `${other}.sqlite`,
    ].sort(),
  );
  await rm(join(dir, `${pubkey}.sqlite.lock`), { recursive: true });
  await forgetting;
  expect(await readdir(dir)).toEqual([`${other}.sqlite`]);
});

it("test_a_pi_close_that_never_ends_leaves_the_files_and_lock", async () => {
  const dir = await piFolder();
  await writeFile(join(dir, `${pubkey}.sqlite`), "");
  await mkdir(join(dir, `${pubkey}.sqlite.lock`));
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await forgetClosedPi(pubkey, "buzz.pi/pi", 300);
  expect(error).toHaveBeenCalled();
  expect((await readdir(dir)).sort()).toEqual(
    [`${pubkey}.sqlite`, `${pubkey}.sqlite.lock`].sort(),
  );
});
