import { appendFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(tmpdir(), "thought-bridge");

/** Matches thought_bridge.codex_turn_spool on the nest. */
export function codexTurnSpool(turnId) {
  const safe = turnId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80) || "unknown";
  return join(ROOT, `codex-turn-${safe}`);
}

export async function appendCodexReasoning(turnId, itemId, text) {
  const clean = text.trim();
  if (!turnId || !itemId || !clean) return;
  const dir = codexTurnSpool(turnId);
  await mkdir(ROOT, { recursive: true, mode: 0o700 });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const payload = {
    id: itemId,
    text: clean.length > 24_000 ? clean.slice(0, 24_000) : clean,
  };
  await appendFile(
    join(dir, "reasoning.jsonl"),
    `${JSON.stringify(payload)}\n`,
    {
      mode: 0o600,
    },
  );
}
