// @vitest-environment node
import { mkdtemp, readdir, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { forgetHistory } from "./history";

const pubkey = "b".repeat(64);
const other = "c".repeat(64);
const saved = process.env.XDG_DATA_HOME;
afterEach(() => {
  process.env.XDG_DATA_HOME = saved;
});

it("test_removing_a_pi_agent_deletes_only_its_own_databases", async () => {
  const data = await mkdtemp(join(tmpdir(), "history-"));
  process.env.XDG_DATA_HOME = data;
  const dir = join(data, "buzz", "pi", "agents");
  await mkdir(dir, { recursive: true });
  const names = [
    `${pubkey}.sqlite`,
    `${pubkey}.sqlite-wal`,
    `${pubkey}.sqlite-shm`,
    `${pubkey}@relay.test.sqlite`,
    `${other}.sqlite`,
    `${other}.sqlite-wal`,
  ];
  for (const name of names) await writeFile(join(dir, name), "");
  expect(await forgetHistory("/data", pubkey, "buzz.pi/pi")).toBeUndefined();
  expect((await readdir(dir)).sort()).toEqual([
    `${other}.sqlite`,
    `${other}.sqlite-wal`,
  ]);
});

it("test_removing_another_harness_agent_says_where_its_conversations_stay", async () => {
  expect(await forgetHistory("/data", pubkey, "buzz.codex/codex")).toBe(
    "/data/private/codex-home",
  );
  expect(await forgetHistory("/data", pubkey, "buzz.claude-code/claude-code")).toMatch(
    /\.claude\/projects$/,
  );
});
