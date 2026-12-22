import { describe, expect, it } from "vitest";
import { codexTurns } from "../../bundled/codex/transcript";
import { wakeSection } from "../agent-harness/plugin-wake";
import {
  promptSections,
  type ToolItem,
  type TranscriptItem,
} from "./activity-transcript";
import {
  computeDiffSummary,
  describePromptOrigin,
  extractFailureSummary,
  humanizeTool,
  previewText,
  summarizeEditedFiles,
  unwrapShellCommand,
} from "./transcript-presentation";

function tool(patch: Partial<ToolItem> = {}): ToolItem {
  return {
    id: "t1",
    toolCallId: "t1",
    at: 1000,
    completedAt: 2500,
    type: "tool",
    title: "Run echo hi",
    kind: "execute",
    status: "completed",
    input: "{}",
    output: "",
    paths: [],
    diffs: [],
    truncated: false,
    ...patch,
  };
}

describe("transcript-presentation", () => {
  it("unwraps single- and multi-line login shell wrappers and cd continuations", () => {
    expect(
      unwrapShellCommand(
        "zsh -lc 'cd /Users/dev/work/app && pnpm vitest run src/foo.test.ts'",
      ),
    ).toEqual({
      command: "pnpm vitest run src/foo.test.ts",
      cwd: "app",
    });

    expect(
      unwrapShellCommand(
        `zsh -lc 'set -euo pipefail\ncd /Users/dev/work/app\npnpm test\necho done'`,
      ),
    ).toEqual({
      command: "pnpm test",
      cwd: "app",
    });

    expect(unwrapShellCommand("cd /repo &&\nnpm test")).toEqual({
      command: "npm test",
      cwd: "repo",
    });

    expect(unwrapShellCommand("cd /repo && \\\nnpm test")).toEqual({
      command: "npm test",
      cwd: "repo",
    });
  });

  it("flattens Markdown previews in bounded time without mangling plain math", () => {
    expect(previewText("a * b * c")).toBe("a * b * c");
    const started = performance.now();
    const huge = "[".repeat(40_000);
    const out = previewText(huge, 120);
    expect(out.length).toBeLessThanOrEqual(120);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("extracts the final exit code and skips exit-code boilerplate lines", () => {
    const failed = extractFailureSummary(
      tool({
        status: "failed",
        output:
          "Command exited with code 0\nExit code 2\nTypeError: cannot read property 'id' of undefined\n",
      }),
    );
    expect(failed.exitCode).toBe(2);
    expect(failed.excerpt).toBe(
      "TypeError: cannot read property 'id' of undefined",
    );

    const python = extractFailureSummary(
      tool({
        status: "failed",
        output:
          'Traceback (most recent call last):\n  File "app.py", line 4, in <module>\nValueError: bad input\n',
      }),
    );
    expect(python.excerpt).toBe("ValueError: bad input");
  });

  it("parses snippet diffs without fabricated line numbers and multi-file Codex patches via parsePatch", () => {
    const snippet = computeDiffSummary(
      tool({
        kind: "edit",
        diffs: [
          {
            path: "/repo/src/outbox.ts",
            oldText: "a\nb\nc",
            newText: "a\nB1\nB2\nc",
          },
        ],
      }),
    );
    expect(snippet.added).toBe(2);
    expect(snippet.removed).toBe(1);
    expect(snippet.hunks[0]?.hasLineNumbers).toBe(false);
    expect(snippet.hunks[0]?.lines.every((l) => l.oldLine === undefined)).toBe(
      true,
    );

    const turns = codexTurns(
      [
        {
          id: "t-codex",
          status: "completed",
          error: null,
          startedAt: 1,
          completedAt: 2,
          items: [
            {
              type: "fileChange",
              id: "fc",
              status: "completed",
              changes: [
                {
                  path: "src/empty.ts",
                  kind: { type: "add" },
                  diff: "",
                },
                {
                  path: "src/moved-from.ts",
                  kind: { type: "update", move_path: "src/moved-to.ts" },
                  diff: "Moved to: src/moved-to.ts\n",
                },
                {
                  path: "src/fix.patch",
                  kind: { type: "add" },
                  diff: "@@ -1 +1 @@\n-old\n+new\n",
                },
                {
                  path: "src/a.ts",
                  kind: { type: "update" },
                  diff: "@@ -1 +1 @@\n--- old comment\n+++ new comment\n",
                },
                {
                  path: "src/old.ts",
                  kind: { type: "update", move_path: "src/renamed.ts" },
                  diff: "@@ -1 +1 @@\n-x\n+y\n\nMoved to: src/renamed.ts\n",
                },
              ],
            },
          ],
        },
      ],
      { channelId: "c", root: "r" },
    );
    const editTool = turns[0]?.items[0];
    expect(editTool?.type).toBe("tool");
    if (editTool?.type !== "tool") return;
    const parsed = computeDiffSummary(editTool);
    expect(
      parsed.hunks.map((h) => [h.path, h.isNew, h.added, h.removed]),
    ).toEqual([
      ["src/fix.patch", true, 3, 0],
      ["src/a.ts", false, 1, 1],
      ["src/renamed.ts", false, 1, 1],
    ]);

    // Multi-line plain edit status output must not be misparsed as added code
    const plain = computeDiffSummary(
      tool({
        kind: "edit",
        paths: ["src/a.ts"],
        output: "Updated src/a.ts successfully.\n3 lines written.",
      }),
    );
    expect(plain).toEqual({ added: 0, removed: 0, hunks: [] });
  });

  it("labels write-only edits neutrally, deduplicates edited-file pills, and includes nested script edits", () => {
    const writeOnly = tool({
      id: "w1",
      title: "Write src/existing.ts",
      kind: "edit",
      paths: ["src/existing.ts"],
      diffs: [{ path: "src/existing.ts", newText: "export const a = 1;\n" }],
    });
    expect(humanizeTool(writeOnly).verb).toBe("Write");
    expect(computeDiffSummary(writeOnly).hunks[0]?.isNew).toBe(false);

    const nestedEdit = tool({
      id: "ne",
      kind: "edit",
      paths: ["/a/x.ts"],
      diffs: [{ path: "/a/x.ts", oldText: "a", newText: "b\nc" }],
    });
    const script = tool({
      id: "script",
      title: "exec",
      children: [nestedEdit],
    });
    const failedEdit = tool({
      id: "fe",
      kind: "edit",
      status: "failed",
      paths: ["/a/fail.ts"],
      diffs: [{ path: "/a/fail.ts", oldText: "a", newText: "b" }],
    });
    const items: TranscriptItem[] = [
      tool({
        id: "e1",
        kind: "edit",
        paths: ["/a/x.ts"],
        diffs: [{ path: "/a/x.ts", oldText: "1", newText: "2" }],
      }),
      script,
      failedEdit,
    ];
    expect(summarizeEditedFiles(items)).toEqual([
      { path: "/a/x.ts", file: "x.ts", added: 3, removed: 2 },
    ]);
  });

  it("extracts readable wake and handoff previews after Text: from real wakeSection output", () => {
    const pluginWake = wakeSection({
      type: "plugin",
      id: "w1",
      channel: "ch-1",
      plugin: "example.plugin",
      text: "Check the failing deploy job",
      at: 1_700_000_000_000,
    });
    expect(
      describePromptOrigin({
        id: "pw",
        at: 1,
        type: "prompt",
        text: pluginWake,
        sections: promptSections(pluginWake),
        steer: false,
      }),
    ).toEqual({
      kind: "wake",
      label: "Wake",
      preview: "Check the failing deploy job",
    });

    const handoffWake = wakeSection({
      type: "plugin",
      id: "w2",
      channel: "ch-1",
      from: { channel: "ch-1", root: "r-1" },
      text: "Continue verifying PR #42",
      at: 1_700_000_000_000,
    });
    expect(
      describePromptOrigin({
        id: "hw",
        at: 1,
        type: "prompt",
        text: handoffWake,
        sections: promptSections(handoffWake),
        steer: false,
      }),
    ).toEqual({
      kind: "handoff",
      label: "Handoff",
      preview: "Continue verifying PR #42",
    });
  });
});
