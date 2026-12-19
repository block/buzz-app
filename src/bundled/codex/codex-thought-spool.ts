import { appendFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(tmpdir(), "thought-bridge");

/** Matches `thought_bridge.spool_dir("codex-turn-" + turnId)` on the nest. */
export function codexTurnSpool(turnId: string): string {
  const safe = turnId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80) || "unknown";
  return join(ROOT, `codex-turn-${safe}`);
}

export async function appendCodexReasoning(
  turnId: string,
  itemId: string,
  text: string,
): Promise<void> {
  const clean = text.trim();
  if (!turnId || !itemId || !clean) return;
  const dir = codexTurnSpool(turnId);
  await mkdir(ROOT, { recursive: true, mode: 0o700 });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const line =
        JSON.stringify({
          id: itemId,
          text: clean.length > 24_000 ? clean.slice(0, 24_000) : clean,
        }) + "\n";
  await appendFile(join(dir, "reasoning.jsonl"), line, { mode: 0o600 });
}

export function reasoningPublicText(item: {
  type: string;
  summary?: unknown;
  content?: unknown;
}): string {
  if (item.type !== "reasoning") return "";
  const texts = (part: unknown) =>
    Array.isArray(part) ? part.map(String).filter(Boolean) : [];
  const summary = texts(item.summary);
  const content = texts(item.content).filter((t) => !summary.includes(t));
  return [...summary, ...content].join("\n\n").trim();
}