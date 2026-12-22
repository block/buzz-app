import {
  buzzToolTitle,
  type ToolDiff,
  type ToolItem,
  type TranscriptItem,
  type TranscriptTurn,
} from "./activity-transcript";

export type ToolCategory =
  | "execute"
  | "read"
  | "edit"
  | "search"
  | "fetch"
  | "mcp"
  | "other";

export type ParsedCommand = Readonly<{
  command: string;
  cwd?: string;
}>;

export type SummarizedPath = Readonly<{
  file: string;
  dir: string;
  full: string;
}>;

export type HumanizedTool = Readonly<{
  verb: string;
  target: string;
  cwd?: string;
  rawName?: string;
  category: ToolCategory;
}>;

export type FailureSummary = Readonly<{
  exitCode?: number;
  excerpt?: string;
}>;

export type DiffLine = Readonly<{
  kind: "context" | "add" | "remove";
  oldLine?: number;
  newLine?: number;
  text: string;
}>;

export type ParsedDiff = Readonly<{
  path: string;
  file: string;
  dir: string;
  isNew: boolean;
  hasLineNumbers: boolean;
  added: number;
  removed: number;
  lines: readonly DiffLine[];
}>;

export type DiffSummary = Readonly<{
  added: number;
  removed: number;
  hunks: readonly ParsedDiff[];
}>;

export type EditedFilePill = Readonly<{
  path: string;
  file: string;
  added: number;
  removed: number;
}>;

export type TurnSegment =
  | {
      kind: "item";
      id: string;
      item: TranscriptItem;
      isFinalAnswer?: boolean;
    }
  | {
      kind: "work-group";
      id: string;
      items: readonly TranscriptItem[];
      clustered: boolean;
      summary: string;
      durationMs?: number;
      hasFailure: boolean;
    };

const ACTIONS: Record<string, string> = {
  execute: "Run",
  read: "Read",
  edit: "Edit",
  delete: "Delete",
  move: "Move",
  search: "Search",
  fetch: "Fetch",
  think: "Think",
};

const BARE_SEARCH_NAMES = new Set(["grep", "glob", "search"]);
const BARE_FETCH_NAMES = new Set(["webfetch", "websearch", "fetch"]);
const BARE_READ_NAMES = new Set(["read"]);

export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${Math.round(count / 1_000)}k`;
  return String(count);
}

export type PromptOriginKind =
  | "person"
  | "timer"
  | "watch"
  | "handoff"
  | "wake"
  | "compaction"
  | "request";

export type PromptOrigin = Readonly<{
  kind: PromptOriginKind;
  label: string;
  preview: string;
}>;

const extractWakeText = (body: string) => {
  const afterHeader = /(?:^|\n)Text:[ \t]*(?:\n([\s\S]+)|([^\n]+))/.exec(body);
  return (afterHeader?.[1] ?? afterHeader?.[2] ?? body).trim();
};

/** Classifies a turn prompt by its Buzz framing sections (Attention timer/watch,
 * self-handoff, wake, compaction continuation, person, or generic request) and
 * extracts a readable single-line preview. */
export function describePromptOrigin(
  item: Extract<TranscriptItem, { type: "prompt" }>,
): PromptOrigin {
  const byTag = (tag: string) =>
    item.sections.find((s) => s.tag === tag)?.body.trim();

  const timerBody = byTag("buzz-timer");
  if (timerBody !== undefined) {
    const promptLine = /^Prompt:\s*(.+)$/m.exec(timerBody)?.[1]?.trim();
    const timerName = /^Timer:\s*(.+)$/m.exec(timerBody)?.[1]?.trim();
    const preview =
      stripMarkdownPreview(promptLine || timerName || item.text, 140) ||
      "Scheduled timer";
    return { kind: "timer", label: "Timer", preview };
  }

  const watchTask = byTag("watch-task");
  if (watchTask !== undefined) {
    const watchOutput = byTag("watch-output");
    const observed = byTag("observed-message");
    const observedContent = observed
      ? /"content"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(observed)?.[1]
      : undefined;
    let decodedObserved: string | undefined;
    if (observedContent) {
      try {
        decodedObserved = JSON.parse(`"${observedContent}"`) as string;
      } catch {
        decodedObserved = observedContent;
      }
    }
    const watchName = /(?:watch|Function subscription)\s+"([^"]+)"/.exec(
      watchTask,
    )?.[1];
    const preview =
      stripMarkdownPreview(
        watchOutput || decodedObserved || watchName || watchTask,
        140,
      ) || "Attention watch";
    return { kind: "watch", label: "Watch", preview };
  }

  const handoff = byTag("self-handoff");
  if (handoff !== undefined) {
    return {
      kind: "handoff",
      label: "Handoff",
      preview:
        stripMarkdownPreview(extractWakeText(handoff) || item.text, 140) ||
        "Handoff",
    };
  }

  const wake = byTag("plugin-wake") ?? byTag("app-wake");
  if (wake !== undefined) {
    return {
      kind: "wake",
      label: "Wake",
      preview:
        stripMarkdownPreview(extractWakeText(wake) || item.text, 140) || "Wake",
    };
  }

  const trimmed = item.text.trim();
  if (trimmed.startsWith("This session is being continued")) {
    return {
      kind: "compaction",
      label: "Compaction",
      preview: stripMarkdownPreview(trimmed, 140) || "Continued session",
    };
  }

  if (item.author) {
    return {
      kind: "person",
      label: item.author,
      preview: stripMarkdownPreview(trimmed, 140) || item.author,
    };
  }

  return {
    kind: "request",
    label: "Request",
    preview: stripMarkdownPreview(trimmed, 140) || "Request",
  };
}

/** Strips Markdown syntax for single-line previews without mutating raw text. */
export function stripMarkdownPreview(raw: string, maxLen = 120): string {
  const firstLine =
    raw
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !/^```/.test(l) && !/^---+$/.test(l)) ?? "";
  const cleaned = firstLine
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s*/, "")
    .replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

/** Finds the matching closing quote for a single- or double-quoted shell string starting at `start`. */
function scanQuoted(text: string, start: number): number {
  const quote = text[start];
  if (quote !== "'" && quote !== '"') return -1;
  let i = start + 1;
  while (i < text.length) {
    if (quote === "'") {
      if (text[i] === "'") {
        // Handle '\'' or '"'"' escaped single quotes inside single-quoted shell strings
        if (text.startsWith(`'\\''`, i)) {
          i += 4;
          continue;
        }
        if (text.startsWith(`'"'"'`, i)) {
          i += 5;
          continue;
        }
        return i;
      }
      i++;
    } else {
      if (text[i] === "\\") {
        i += 2;
        continue;
      }
      if (text[i] === '"') return i;
      i++;
    }
  }
  return -1;
}

function unescapeShellQuoted(body: string, quote: "'" | '"'): string {
  return quote === "'"
    ? body.replaceAll(`'"'"'`, "'").replaceAll(`'\\''`, "'")
    : body.replace(/\\([\\"$`])/g, "$1");
}

/** Unwraps multi-line `zsh -lc '...'` / `bash -lc "..."` wrappers and extracts leading `cd <dir>`. */
export function unwrapShellCommand(raw: string): ParsedCommand {
  let command = raw.trim();

  const prefix = /^(?:(?:\/[\w.-]+)*\/)?(?:zsh|bash|sh)\s+-(?:l?c|c)\s+/.exec(
    command,
  );
  if (prefix) {
    const qStart = prefix[0].length;
    const quote = command[qStart];
    if (quote === "'" || quote === '"') {
      const qEnd = scanQuoted(command, qStart);
      if (qEnd > qStart) {
        const inner = unescapeShellQuoted(
          command.slice(qStart + 1, qEnd),
          quote,
        );
        const suffix = command.slice(qEnd + 1).trim();
        command = suffix ? `${inner} ${suffix}` : inner;
      }
    }
  }

  let cwd: string | undefined;
  const extractCd = (text: string): string => {
    const m =
      /^cd\s+(?:'([^']+)'|"([^"]+)"|([^\s;&|\n]+))\s*(?:&&|;|\n)\s*([\s\S]*)$/.exec(
        text.trim(),
      );
    if (!m) return text;
    const rawDir = m[1] ?? m[2] ?? m[3] ?? "";
    const parts = rawDir.replace(/\/+$/, "").split("/").filter(Boolean);
    cwd = parts.at(-1) || rawDir;
    return (m[4] ?? "").trim();
  };

  // Skip leading shell boilerplate lines (`set -e`, `set -euo pipefail`, comments) and `cd`
  const lines = command.split("\n");
  const kept: string[] = [];
  let inHeader = true;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (inHeader) {
      if (line === "\\" || /^set\s+-[a-z]+(?:\s+-o\s+\w+)*$/i.test(line)) {
        continue;
      }
      const cdOnly =
        /^cd\s+(?:'([^']+)'|"([^"]+)"|([^\s;&|]+))\s*(?:(?:&&|;)\s*\\?|\\)?$/.exec(
          line,
        );
      if (cdOnly) {
        const rawDir = cdOnly[1] ?? cdOnly[2] ?? cdOnly[3] ?? "";
        const parts = rawDir.replace(/\/+$/, "").split("/").filter(Boolean);
        cwd = parts.at(-1) || rawDir;
        continue;
      }
      inHeader = false;
    }
    kept.push(line);
  }

  let first = "";
  for (const candidate of kept) {
    const stripped = extractCd(
      cwd ? candidate.replace(/^(?:&&|;)\s*/, "") : candidate,
    );
    if (stripped && stripped !== "\\") {
      first = stripped;
      break;
    }
  }
  if (!first) first = command.trim();

  return { command: first, ...(cwd ? { cwd } : {}) };
}

/** Splits an absolute or deep file path into prominent filename + concise parent directory. */
export function summarizePath(fullPath: string): SummarizedPath {
  const normalized = fullPath.replace(/\\/g, "/").trim();
  const segments = normalized.split("/").filter(Boolean);
  const file = segments.at(-1) ?? normalized;
  if (segments.length <= 1) return { file, dir: "", full: fullPath };

  const anchorIdx = segments.findIndex((s) =>
    [
      "src",
      "tests",
      "crates",
      "packages",
      "docs",
      "scripts",
      "app",
      "lib",
    ].includes(s),
  );
  const dirSegments =
    anchorIdx >= 0 && anchorIdx < segments.length - 1
      ? segments.slice(anchorIdx, -1)
      : segments.slice(Math.max(0, segments.length - 3), -1);

  return {
    file,
    dir: dirSegments.join("/"),
    full: fullPath,
  };
}

function parseJsonInput(input: string): Record<string, unknown> | undefined {
  if (!input || input === "{}") return undefined;
  try {
    const parsed = JSON.parse(input);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function extractToolArgHint(
  item: ToolItem,
  keys: readonly string[] = [
    "description",
    "pattern",
    "query",
    "q",
    "url",
    "file_path",
    "path",
    "pr",
    "channel",
    "name",
    "slug",
    "tool_names",
  ],
): string {
  const parsed = parseJsonInput(item.input);
  if (!parsed) return "";
  for (const key of keys) {
    const value = parsed[key];
    if (typeof value === "string" && value.trim()) {
      return value.length > 80 ? `${value.slice(0, 79)}…` : value;
    }
    if (Array.isArray(value) && value.length > 0) {
      return value.map(String).join(", ").slice(0, 80);
    }
  }
  return "";
}

/**
 * Produces a concise, readable tool label while keeping non-Buzz third-party
 * tool names verbatim as sent by their adapter.
 */
export function humanizeTool(item: ToolItem): HumanizedTool {
  const fullTitle = item.title.trim();
  const firstLine =
    fullTitle
      .split("\n")
      .find((l) => l.trim().length > 0)
      ?.trim() ?? "";

  if (item.kind === "execute") {
    const rawCmd = fullTitle.replace(/^Run(?:\s+|$)/i, "");
    const parsed = unwrapShellCommand(rawCmd);
    return {
      verb: "Run",
      target: parsed.command || "command",
      ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
      category: "execute",
    };
  }

  if (item.kind === "edit" || item.kind === "delete" || item.kind === "move") {
    const pathCandidate =
      item.diffs[0]?.path ||
      item.paths[0] ||
      firstLine.replace(/^(?:Edit|Write|Delete|Move)(?:\s+|$)/i, "");
    const summarized = pathCandidate ? summarizePath(pathCandidate) : undefined;
    const isWriteOnly =
      item.diffs.length > 0 && item.diffs.every((d) => d.oldText === undefined);
    const verb =
      item.kind === "delete"
        ? "Delete"
        : item.kind === "move"
          ? "Move"
          : isWriteOnly
            ? "Write"
            : "Edit";
    const fileCount = new Set([...item.diffs.map((d) => d.path), ...item.paths])
      .size;
    const extraCount = fileCount > 1 ? ` (+${fileCount - 1} more)` : "";
    return {
      verb,
      target: summarized
        ? `${summarized.file}${extraCount}`
        : firstLine || "file",
      ...(summarized?.dir ? { cwd: summarized.dir } : {}),
      category: "edit",
    };
  }

  if (item.kind === "read") {
    const inputPath = extractToolArgHint(item, ["file_path", "path"]);
    const stripped = firstLine.replace(/^Read(?:\s+|$)/i, "");
    const pathCandidate =
      item.paths[0] ||
      inputPath ||
      (BARE_READ_NAMES.has(stripped.toLowerCase()) ? "" : stripped);
    const rangeMatch = /\s*(\(lines?\s+[^)]+\)|:\d+(?:-\d+)?)$/.exec(firstLine);
    const summarized = pathCandidate ? summarizePath(pathCandidate) : undefined;
    const suffix = rangeMatch?.[1] ? ` ${rangeMatch[1]}` : "";
    return {
      verb: "Read",
      target: summarized ? `${summarized.file}${suffix}` : firstLine || "file",
      ...(summarized?.dir ? { cwd: summarized.dir } : {}),
      category: "read",
    };
  }

  if (item.kind === "search") {
    const rawDetail = fullTitle.replace(/^Search(?:\s+|$)/i, "");
    if (!rawDetail || BARE_SEARCH_NAMES.has(rawDetail.toLowerCase())) {
      const pattern = extractToolArgHint(item, ["pattern", "query", "q"]);
      const pathHint = item.paths[0] || extractToolArgHint(item, ["path"]);
      const dir = pathHint ? summarizePath(pathHint).file : undefined;
      return {
        verb: "Search",
        target: pattern || pathHint || rawDetail || "workspace",
        ...(dir && pattern ? { cwd: dir } : {}),
        category: "search",
      };
    }
    const parsed = unwrapShellCommand(rawDetail);
    return {
      verb: "Search",
      target: parsed.command || item.paths[0] || "workspace",
      ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
      category: "search",
    };
  }

  if (item.kind === "fetch") {
    const detail = firstLine.replace(/^Fetch(?:\s+|$)/i, "");
    if (!detail || BARE_FETCH_NAMES.has(detail.toLowerCase())) {
      const target = extractToolArgHint(item, ["url", "query", "q"]);
      return {
        verb: "Fetch",
        target: target || detail || "URL",
        category: "fetch",
      };
    }
    return {
      verb: "Fetch",
      target: detail,
      category: "fetch",
    };
  }

  // Host's own Buzz tool titles only (never special-case plugins).
  const buzzTitle = buzzToolTitle(item);
  if (buzzTitle) {
    return {
      verb: buzzTitle,
      target: extractToolArgHint(item),
      rawName: firstLine,
      category: "mcp",
    };
  }

  const action = ACTIONS[item.kind];
  if (action) {
    const detail = firstLine.replace(
      new RegExp(`^${action}(?:\\s+|$)`, "i"),
      "",
    );
    return {
      verb: action,
      target: detail,
      category: "other",
    };
  }

  const hint = extractToolArgHint(item, [
    "description",
    "query",
    "q",
    "pattern",
    "path",
  ]);
  return {
    verb: firstLine || "tool",
    target: hint,
    category:
      firstLine.includes(".") || firstLine.includes("__") ? "mcp" : "other",
  };
}

const EXIT_CODE_RE =
  /(?:Command exited with code|exit(?:ed with)?\s+(?:code|status)|Process exited with code)\s*:?\s*(-?\d+)/gi;
const EXIT_ONLY_LINE_RE =
  /^(?:(?:command|process)\s+)?exit(?:ed\s+with)?\s*(?:code|status)?\s*:?\s*-?\d+\.?$/i;

/** Extracts the final exit code and first non-boilerplate error line from a failed tool's output. */
export function extractFailureSummary(item: ToolItem): FailureSummary {
  const output = item.output || "";
  const exitMatches = [...output.matchAll(EXIT_CODE_RE)];
  const lastExit = exitMatches.at(-1)?.[1];
  const exitCode =
    lastExit !== undefined ? Number.parseInt(lastExit, 10) : undefined;

  const lines = output
    .split("\n")
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !EXIT_ONLY_LINE_RE.test(l) &&
        !/^stderr:?$/i.test(l) &&
        !/^stdout:?$/i.test(l),
    );

  const errorLine =
    lines.find((l) =>
      /(?:^FAIL\b|Error:|AssertionError|TypeError|SyntaxError|TS\d{4}:|ENOENT|cannot find|expected\s+.+to\s+)/i.test(
        l,
      ),
    ) ?? lines[0];

  const excerpt = errorLine
    ? errorLine.length > 140
      ? `${errorLine.slice(0, 139)}…`
      : errorLine
    : undefined;

  return {
    ...(exitCode !== undefined && Number.isFinite(exitCode)
      ? { exitCode }
      : {}),
    ...(excerpt ? { excerpt } : {}),
  };
}

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\n$/, "").split("\n");
}

/** Parses a snippet ToolDiff without fabricating file line numbers. */
function parseToolDiff(diff: ToolDiff): ParsedDiff {
  const summary = summarizePath(diff.path);
  const isNew = diff.oldText === undefined;
  const before = isNew ? [] : splitLines(diff.oldText ?? "");
  const after = splitLines(diff.newText);

  let head = 0;
  while (
    head < before.length &&
    head < after.length &&
    before[head] === after[head]
  ) {
    head++;
  }
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail++;
  }

  const contextBeforeStart = Math.max(0, head - 2);
  const contextAfterEnd = Math.min(after.length, after.length - tail + 2);

  const lines: DiffLine[] = [];
  for (let i = contextBeforeStart; i < head; i++) {
    lines.push({ kind: "context", text: before[i] ?? "" });
  }

  const removed = before.slice(head, before.length - tail);
  const added = after.slice(head, after.length - tail);

  for (const text of removed) lines.push({ kind: "remove", text });
  for (const text of added) lines.push({ kind: "add", text });

  const newTailStart = after.length - tail;
  const tailCount = Math.min(2, contextAfterEnd - newTailStart);
  for (let i = 0; i < tailCount; i++) {
    lines.push({ kind: "context", text: after[newTailStart + i] ?? "" });
  }

  return {
    path: diff.path,
    file: summary.file,
    dir: summary.dir,
    isNew: false,
    hasLineNumbers: false,
    added: added.length,
    removed: removed.length,
    lines,
  };
}

/** Parses one or more unified diffs from tool output, preserving hunk line numbers and `---`/`+++` content lines. */
function parseUnifiedDiffsFromOutput(item: ToolItem): ParsedDiff[] {
  if (!item.output || !/^@@\s+-\d+/m.test(item.output)) return [];
  const rawLines = item.output.split("\n");
  const result: ParsedDiff[] = [];

  type Builder = {
    path: string;
    isNew: boolean;
    added: number;
    removed: number;
    lines: DiffLine[];
  };

  let current: Builder | undefined;
  let inHunk = false;
  let oldLine = 1;
  let newLine = 1;
  let oldRemaining = 0;
  let newRemaining = 0;
  let fileIndex = 0;

  const ensureCurrent = (path?: string) => {
    if (!current) {
      const resolved =
        path ?? item.paths[fileIndex] ?? item.paths[0] ?? "patch";
      current = {
        path: resolved,
        isNew: false,
        added: 0,
        removed: 0,
        lines: [],
      };
    }
    return current;
  };

  const flush = () => {
    if (!current || (!current.added && !current.removed)) {
      current = undefined;
      return;
    }
    const summary = summarizePath(current.path);
    result.push({
      path: current.path,
      file: summary.file,
      dir: summary.dir,
      isNew: current.isNew,
      hasLineNumbers: true,
      added: current.added,
      removed: current.removed,
      lines: current.lines,
    });
    fileIndex++;
    current = undefined;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i] ?? "";
    const next = rawLines[i + 1];
    const remainingInHunk = inHunk && (oldRemaining > 0 || newRemaining > 0);

    if (!remainingInHunk && raw.startsWith("diff --git ")) {
      flush();
      inHunk = false;
      continue;
    }

    if (
      !remainingInHunk &&
      raw.startsWith("--- ") &&
      next?.startsWith("+++ ")
    ) {
      flush();
      inHunk = false;
      const oldPath = raw.slice(4).trim().replace(/^a\//, "");
      const newPath = next.slice(4).trim().replace(/^b\//, "");
      const isNew = raw.trim() === "--- /dev/null";
      const targetPath = next.trim() === "+++ /dev/null" ? oldPath : newPath;
      current = {
        path: targetPath || (item.paths[fileIndex] ?? "patch"),
        isNew,
        added: 0,
        removed: 0,
        lines: [],
      };
      i++;
      continue;
    }

    if (!remainingInHunk) {
      const hunk = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/.exec(
        raw,
      );
      if (hunk) {
        ensureCurrent();
        oldLine = Number.parseInt(hunk[1] ?? "1", 10);
        oldRemaining = hunk[2] !== undefined ? Number.parseInt(hunk[2], 10) : 1;
        newLine = Number.parseInt(hunk[3] ?? "1", 10);
        newRemaining = hunk[4] !== undefined ? Number.parseInt(hunk[4], 10) : 1;
        inHunk = true;
        continue;
      }
    }

    if (!inHunk) continue;
    if (raw === "\\ No newline at end of file") continue;

    const target = ensureCurrent();
    if (raw.startsWith("+")) {
      target.added++;
      target.lines.push({
        kind: "add",
        newLine: newLine++,
        text: raw.slice(1),
      });
      if (newRemaining > 0) newRemaining--;
    } else if (raw.startsWith("-")) {
      target.removed++;
      target.lines.push({
        kind: "remove",
        oldLine: oldLine++,
        text: raw.slice(1),
      });
      if (oldRemaining > 0) oldRemaining--;
    } else if (raw.startsWith(" ")) {
      target.lines.push({
        kind: "context",
        oldLine: oldLine++,
        newLine: newLine++,
        text: raw.slice(1),
      });
      if (oldRemaining > 0) oldRemaining--;
      if (newRemaining > 0) newRemaining--;
    }
  }

  flush();
  return result;
}

export function computeDiffSummary(item: ToolItem): DiffSummary {
  const hunks: ParsedDiff[] = item.diffs.map(parseToolDiff);
  if (!hunks.length && item.kind === "edit") {
    hunks.push(...parseUnifiedDiffsFromOutput(item));
  }
  const added = hunks.reduce((sum, h) => sum + h.added, 0);
  const removed = hunks.reduce((sum, h) => sum + h.removed, 0);
  return { added, removed, hunks };
}

export function walkItems(
  items: readonly TranscriptItem[],
  visit: (item: TranscriptItem) => void,
): void {
  for (const item of items) {
    visit(item);
    if (item.type === "tool" && item.children?.length) {
      walkItems(item.children, visit);
    }
  }
}

export function isToolOwnFailure(item: ToolItem): boolean {
  return item.status === "failed" || item.status === "terminated";
}

export function countFailedChildren(item: ToolItem): number {
  if (!item.children?.length) return 0;
  let count = 0;
  walkItems(item.children, (child) => {
    if (child.type === "tool" && isToolOwnFailure(child)) count++;
  });
  return count;
}

export function isToolRunning(item: ToolItem): boolean {
  return item.status === "in_progress" || item.status === "pending";
}

const QUIET_ORIGIN_KINDS = new Set<PromptOriginKind>([
  "timer",
  "watch",
  "handoff",
  "wake",
]);

/** Summarizes an automated turn (timer, watch, handoff, or wake) that finished
 * cleanly without posting to Buzz, editing files, or failing so it can start
 * collapsed as a single expandable row instead of a full turn card. */
export function quietAutomatedTurnSummary(
  turn: TranscriptTurn,
  headerPrompt: Extract<TranscriptItem, { type: "prompt" }> | undefined,
  state: "working" | "unknown" | "ended",
): Readonly<{ origin: PromptOrigin; preview: string }> | undefined {
  if (
    !headerPrompt ||
    turnStatus(turn, state).status !== "completed" ||
    turn.stopReason === "interrupted" ||
    turn.stopReason === "stopped"
  ) {
    return undefined;
  }
  const origin = describePromptOrigin(headerPrompt);
  if (!QUIET_ORIGIN_KINDS.has(origin.kind)) return undefined;

  let hasVisibleOutcome = false;
  let lastUnpostedMessage = "";
  walkItems(turn.items, (item) => {
    if (item.type === "status") {
      hasVisibleOutcome = true;
    } else if (item.type === "message") {
      if (item.posted) hasVisibleOutcome = true;
      else if (item.text.trim()) lastUnpostedMessage = item.text;
    } else if (item.type === "tool") {
      if (
        item.kind === "edit" ||
        isToolOwnFailure(item) ||
        isToolRunning(item)
      ) {
        hasVisibleOutcome = true;
      }
    }
  });
  if (hasVisibleOutcome) return undefined;

  const preview =
    (lastUnpostedMessage
      ? stripMarkdownPreview(lastUnpostedMessage, 140)
      : "") || origin.preview;
  return { origin, preview };
}

function isEditItem(item: TranscriptItem): boolean {
  return item.type === "tool" && item.kind === "edit";
}

function isReplyItem(item: TranscriptItem): boolean {
  return item.type === "message" && item.posted === true;
}

function hasNestedReplyOrEdit(item: ToolItem): boolean {
  if (!item.children?.length) return false;
  let found = false;
  walkItems(item.children, (child) => {
    if (isReplyItem(child) || isEditItem(child)) found = true;
  });
  return found;
}

/** Deduplicated per-file pills for completed edits only (never failed/pending edits),
 * including edits nested inside script children. */
export function summarizeEditedFiles(
  items: readonly TranscriptItem[],
): EditedFilePill[] {
  const byPath = new Map<
    string,
    { path: string; file: string; added: number; removed: number }
  >();
  walkItems(items, (item) => {
    if (
      item.type !== "tool" ||
      item.kind !== "edit" ||
      item.status !== "completed"
    )
      return;
    const diff = computeDiffSummary(item);
    if (diff.hunks.length > 0) {
      for (const hunk of diff.hunks) {
        const existing = byPath.get(hunk.path);
        if (existing) {
          existing.added += hunk.added;
          existing.removed += hunk.removed;
        } else {
          byPath.set(hunk.path, {
            path: hunk.path,
            file: hunk.file,
            added: hunk.added,
            removed: hunk.removed,
          });
        }
      }
    } else {
      for (const p of item.paths) {
        if (!p || byPath.has(p)) continue;
        byPath.set(p, {
          path: p,
          file: summarizePath(p).file,
          added: 0,
          removed: 0,
        });
      }
    }
  });
  return [...byPath.values()];
}

function summarizeWorkGroup(items: readonly TranscriptItem[]): {
  summary: string;
  durationMs?: number;
  hasFailure: boolean;
} {
  let commands = 0;
  let reads = 0;
  let searches = 0;
  let edits = 0;
  let tools = 0;
  let thoughts = 0;
  let failed = 0;
  let minAt = Number.POSITIVE_INFINITY;
  let maxEnd = 0;

  for (const entry of items) {
    if (entry.at > 0) minAt = Math.min(minAt, entry.at);
    if (entry.type === "thought") {
      thoughts++;
      if (entry.at > 0) maxEnd = Math.max(maxEnd, entry.at);
    } else if (entry.type === "message") {
      if (entry.at > 0) maxEnd = Math.max(maxEnd, entry.at);
    } else if (entry.type === "tool") {
      if (isToolOwnFailure(entry) || countFailedChildren(entry) > 0) failed++;
      const end = entry.completedAt ?? entry.at;
      if (end > 0) maxEnd = Math.max(maxEnd, end);
      const cat = humanizeTool(entry).category;
      if (cat === "execute") commands++;
      else if (cat === "read") reads++;
      else if (cat === "search") searches++;
      else if (cat === "edit") edits++;
      else tools++;
    }
  }

  const parts: string[] = [];
  if (reads > 0) parts.push(`${reads} ${reads === 1 ? "read" : "reads"}`);
  if (searches > 0)
    parts.push(`${searches} ${searches === 1 ? "search" : "searches"}`);
  if (commands > 0)
    parts.push(`${commands} ${commands === 1 ? "command" : "commands"}`);
  if (edits > 0) parts.push(`${edits} ${edits === 1 ? "edit" : "edits"}`);
  if (tools > 0) parts.push(`${tools} ${tools === 1 ? "tool" : "tools"}`);
  if (thoughts > 0)
    parts.push(`${thoughts} ${thoughts === 1 ? "thought" : "thoughts"}`);

  const durationMs =
    Number.isFinite(minAt) && maxEnd > minAt ? maxEnd - minAt : undefined;

  return {
    summary: parts.length ? parts.join(" · ") : "Activity",
    ...(durationMs !== undefined ? { durationMs } : {}),
    hasFailure: failed > 0,
  };
}

/**
 * Segments a turn's items in strict chronological order:
 * - Only promotes a leading non-steer prompt (at index 0 or immediately after a leading system prompt) when `!turn.partial`.
 * - Folds consecutive runs of 3+ routine items (with >=2 tools) into a `work-group`.
 * - Keeps all edits, own failures, scripts with failed children, prompts, plans, messages, and system prompts in place.
 */
export function segmentTurn(
  turn: TranscriptTurn,
  pinnedIds?: ReadonlySet<string>,
): {
  headerPrompt?: Extract<TranscriptItem, { type: "prompt" }>;
  segments: TurnSegment[];
} {
  const items = turn.items;
  let headerPromptIndex = -1;
  if (!turn.partial) {
    const firstNonSystem = items.findIndex((i) => i.type !== "system");
    const candidate = firstNonSystem >= 0 ? items[firstNonSystem] : undefined;
    if (candidate?.type === "prompt" && !candidate.steer) {
      headerPromptIndex = firstNonSystem;
    }
  }

  let lastMessageIndex = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]?.type === "message") {
      lastMessageIndex = i;
      break;
    }
  }

  const segments: TurnSegment[] = [];
  let pendingWork: TranscriptItem[] = [];

  const flushWork = () => {
    if (!pendingWork.length) return;
    const toolCount = pendingWork.filter((e) => e.type === "tool").length;
    const clustered = pendingWork.length >= 3 && toolCount >= 2;
    const stats = summarizeWorkGroup(pendingWork);
    segments.push({
      kind: "work-group",
      id: `work:${pendingWork[0]?.id ?? segments.length}`,
      items: pendingWork,
      clustered,
      ...stats,
    });
    pendingWork = [];
  };

  items.forEach((item, index) => {
    if (index === headerPromptIndex) return;

    if (item.type === "message") {
      const isFinalAnswer =
        item.posted === true ||
        (index === lastMessageIndex &&
          !items.slice(index + 1).some((next) => next.type === "tool"));
      if (!isFinalAnswer && !pinnedIds?.has(item.id)) {
        pendingWork.push(item);
        return;
      }
      flushWork();
      segments.push({
        kind: "item",
        id: item.id,
        item,
        isFinalAnswer,
      });
      return;
    }

    if (item.type === "tool") {
      if (
        isToolOwnFailure(item) ||
        isToolRunning(item) ||
        pinnedIds?.has(item.id) ||
        item.kind === "edit" ||
        countFailedChildren(item) > 0 ||
        hasNestedReplyOrEdit(item)
      ) {
        flushWork();
        segments.push({
          kind: "work-group",
          id: `work:${item.id}`,
          items: [item],
          clustered: false,
          ...summarizeWorkGroup([item]),
        });
        return;
      }
      pendingWork.push(item);
      return;
    }

    if (item.type === "thought") {
      pendingWork.push(item);
      return;
    }

    // system, prompt (steer or partial), plan, status stay strictly in chronological order
    flushWork();
    segments.push({ kind: "item", id: item.id, item });
  });

  flushWork();

  const headerPrompt =
    headerPromptIndex >= 0
      ? (items[headerPromptIndex] as Extract<
          TranscriptItem,
          { type: "prompt" }
        >)
      : undefined;

  return {
    ...(headerPrompt ? { headerPrompt } : {}),
    segments,
  };
}

export function turnStatus(
  turn: TranscriptTurn,
  state: "working" | "unknown" | "ended",
): {
  status: "completed" | "failed" | "stopped" | "working" | "unknown";
  label: string;
} {
  const status =
    turn.error || turn.outcome === "error"
      ? "failed"
      : turn.outcome === "stopped"
        ? "stopped"
        : turn.outcome === "unknown"
          ? "unknown"
          : turn.outcome === "ended"
            ? "completed"
            : state === "working"
              ? "working"
              : turn.endedAt
                ? "completed"
                : "unknown";
  const label =
    status === "failed"
      ? "Failed"
      : status === "stopped"
        ? "Stopped"
        : status === "working"
          ? "Working"
          : status === "completed"
            ? "Completed"
            : "Status unknown";
  return { status, label };
}
