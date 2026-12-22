import { describe, expect, it } from "vitest";
import { codexTurns } from "../../bundled/codex/transcript";
import { wakeSection } from "../agent-harness/plugin-wake";
import {
  promptSections,
  type ToolItem,
  type TranscriptItem,
  type TranscriptTurn,
} from "./activity-transcript";
import {
  computeDiffSummary,
  describePromptOrigin,
  extractFailureSummary,
  humanizeTool,
  segmentTurn,
  stripMarkdownPreview,
  summarizeEditedFiles,
  summarizePath,
  unwrapShellCommand,
} from "./transcript-presentation";

const tool = (patch: Partial<ToolItem>): ToolItem => ({
  id: "t1",
  at: 1000,
  type: "tool",
  toolCallId: "t1",
  title: "git status",
  kind: "execute",
  status: "completed",
  input: "{}",
  output: "",
  diffs: [],
  paths: [],
  truncated: false,
  ...patch,
});

const turn = (
  items: TranscriptItem[],
  patch: Partial<TranscriptTurn> = {},
): TranscriptTurn => ({
  turnId: "t",
  channelId: "c",
  threadRootId: null,
  triggeringEventIds: [],
  newSession: false,
  config: [],
  startedAt: 1000,
  partial: false,
  items,
  ...patch,
});

describe("transcript-presentation", () => {
  it("unwraps single- and multi-line shell wrappers and extracts leading cd without corrupting chained commands", () => {
    expect(
      unwrapShellCommand("zsh -lc 'cd /Users/dev/app\ngit status\ngit diff'"),
    ).toEqual({ command: "git status", cwd: "app" });

    expect(
      unwrapShellCommand("zsh -lc 'git status --short' 2>&1 | tail -5"),
    ).toEqual({ command: "git status --short 2>&1 | tail -5" });

    expect(unwrapShellCommand("set -e\ncd /work/repo\npnpm test")).toEqual({
      command: "pnpm test",
      cwd: "repo",
    });

    expect(unwrapShellCommand("zsh -lc 'a' && rm 'b'")).toEqual({
      command: "a && rm 'b'",
    });
  });

  it("summarizes file paths with filename first and relative anchor dir", () => {
    expect(
      summarizePath(
        "/Users/dev/example-app/src/features/agents/ActivityTranscript.tsx",
      ),
    ).toEqual({
      file: "ActivityTranscript.tsx",
      dir: "src/features/agents",
      full: "/Users/dev/example-app/src/features/agents/ActivityTranscript.tsx",
    });
  });

  it("cleans Markdown syntax for single-line previews", () => {
    expect(
      stripMarkdownPreview("**Reproduced** in [#42](https://example.org/42)"),
    ).toBe("Reproduced in #42");
  });

  it("extracts the last exit code and skips exit-code-only lines for failure excerpts", () => {
    expect(
      extractFailureSummary(
        tool({
          status: "failed",
          output: "Exit code 1\nsrc/a.ts(3,1): bad thing",
        }),
      ),
    ).toEqual({
      exitCode: 1,
      excerpt: "src/a.ts(3,1): bad thing",
    });

    expect(
      extractFailureSummary(
        tool({
          status: "failed",
          output:
            "retrying after exit code 0\nboom\nProcess exited with code 3",
        }),
      ),
    ).toEqual({
      exitCode: 3,
      excerpt: "retrying after exit code 0",
    });

    expect(
      extractFailureSummary(tool({ status: "failed", output: "Exit code 1" })),
    ).toEqual({ exitCode: 1 });
  });

  it("omits fabricated line numbers on snippet diffs and parses multi-file unified diffs with hunk lines", () => {
    const snippet = computeDiffSummary(
      tool({
        kind: "edit",
        diffs: [
          {
            path: "/repo/src/a.ts",
            oldText: "const a = 1;\nconst b = 2;",
            newText: "const a = 1;\nconst b = 3;\nconst c = 4;",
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

    const unified = computeDiffSummary(
      tool({
        kind: "edit",
        paths: ["/r/src/a.ts", "/r/src/b.ts"],
        output: [
          "--- a//r/src/a.ts",
          "+++ b//r/src/a.ts",
          "@@ -10,1 +10,1 @@",
          "---",
          "+++",
          "--- a//r/src/b.ts",
          "+++ b//r/src/b.ts",
          "@@ -5,1 +5,3 @@",
          " x",
          "+y",
          "+z",
        ].join("\n"),
      }),
    );
    expect(unified.hunks.map((h) => [h.path, h.added, h.removed])).toEqual([
      ["/r/src/a.ts", 1, 1],
      ["/r/src/b.ts", 2, 0],
    ]);
    expect(unified.hunks[0]?.hasLineNumbers).toBe(true);
    expect(unified.hunks[0]?.lines.map((l) => [l.kind, l.text])).toEqual([
      ["remove", "--"],
      ["add", "++"],
    ]);
  });

  it("uses input hints for bare Grep/WebFetch/Read/Task tools while keeping unknown third-party MCP names verbatim", () => {
    expect(
      humanizeTool(
        tool({
          kind: "search",
          title: "Grep",
          input: '{"pattern":"useFoo","path":"/r/src"}',
          paths: ["/r/src"],
        }),
      ),
    ).toMatchObject({ verb: "Search", target: "useFoo", cwd: "src" });

    expect(
      humanizeTool(
        tool({
          kind: "fetch",
          title: "WebFetch",
          input: '{"url":"https://example.org"}',
        }),
      ),
    ).toMatchObject({ verb: "Fetch", target: "https://example.org" });

    expect(
      humanizeTool(tool({ kind: "other", title: "mcp__other__read" })).verb,
    ).toBe("mcp__other__read");
  });

  it("deduplicates completed edited files and excludes failed edits", () => {
    const pills = summarizeEditedFiles([
      tool({
        id: "e1",
        kind: "edit",
        diffs: [{ path: "/a/x.ts", oldText: "a", newText: "b" }],
      }),
      tool({
        id: "e2",
        kind: "edit",
        diffs: [{ path: "/a/x.ts", oldText: "c", newText: "d\ne" }],
      }),
      tool({
        id: "e3",
        kind: "edit",
        status: "failed",
        diffs: [{ path: "/a/failed.ts", oldText: "a", newText: "b" }],
      }),
    ]);
    expect(pills).toEqual([
      { path: "/a/x.ts", file: "x.ts", added: 3, removed: 2 },
    ]);
  });

  it("folds runs of 3+ routine items, preserves chronological order on partial turns, and promotes edits and failures", () => {
    const segmented = segmentTurn(
      turn([
        {
          id: "p1",
          at: 1000,
          type: "prompt",
          text: "Fix it",
          sections: [],
          steer: false,
        },
        tool({
          id: "r1",
          kind: "read",
          title: "Read a.ts",
          at: 1100,
          completedAt: 1200,
        }),
        tool({
          id: "r2",
          kind: "search",
          title: "Search foo",
          at: 1200,
          completedAt: 1300,
        }),
        tool({
          id: "c1",
          kind: "execute",
          title: "git status",
          at: 1300,
          completedAt: 1500,
        }),
        tool({
          id: "f1",
          kind: "execute",
          title: "pnpm test",
          status: "failed",
          output: "Error: boom\nExit code 1",
          at: 1600,
        }),
        tool({
          id: "e1",
          kind: "edit",
          title: "Edit a.ts",
          paths: ["src/a.ts"],
          diffs: [{ path: "src/a.ts", oldText: "a", newText: "b" }],
          at: 1700,
        }),
        { id: "m1", at: 1800, type: "message", text: "Fixed.", posted: true },
      ]),
    );
    expect(segmented.headerPrompt?.id).toBe("p1");
    expect(
      segmented.segments.map((s) =>
        s.kind === "work-group" ? (s.clustered ? "cluster" : "flat") : "item",
      ),
    ).toEqual(["cluster", "flat", "flat", "item"]);

    const partial = segmentTurn(
      turn(
        [
          tool({ id: "a" }),
          {
            id: "st",
            at: 1100,
            type: "prompt",
            text: "steer",
            sections: [],
            steer: true,
          },
          tool({ id: "b" }),
        ],
        { partial: true },
      ),
    );
    expect(partial.headerPrompt).toBeUndefined();
    expect(
      partial.segments.flatMap((s) =>
        s.kind === "item" ? [s.id] : s.items.map((i) => i.id),
      ),
    ).toEqual(["a", "st", "b"]);
  });

  it("handles multi-line cd continuations, ---/+++ lines inside diff hunks, and nested script children", () => {
    expect(unwrapShellCommand("cd /repo &&\nnpm test")).toEqual({
      command: "npm test",
      cwd: "repo",
    });
    expect(unwrapShellCommand("cd /repo && \\\nnpm test")).toEqual({
      command: "npm test",
      cwd: "repo",
    });

    const hunkWithMarkers = computeDiffSummary(
      tool({
        kind: "edit",
        paths: ["notes.md"],
        output: "@@ -1 +1 @@\n--- old comment\n+++ new comment\n",
      }),
    );
    expect(hunkWithMarkers.added).toBe(1);
    expect(hunkWithMarkers.removed).toBe(1);
    expect(
      hunkWithMarkers.hunks[0]?.lines.map((l) => [l.kind, l.text]),
    ).toEqual([
      ["remove", "-- old comment"],
      ["add", "++ new comment"],
    ]);

    const nestedEdit = tool({
      id: "ne",
      kind: "edit",
      paths: ["src/nested.ts"],
      diffs: [{ path: "src/nested.ts", oldText: "a", newText: "b" }],
    });
    const nestedReply = {
      id: "nr",
      at: 1100,
      type: "message" as const,
      text: "Posted from script",
      posted: true,
    };
    const nestedFailure = tool({
      id: "nf",
      status: "failed",
      output: "boom",
    });
    const script = tool({
      id: "script",
      title: "exec",
      children: [nestedEdit, nestedReply, nestedFailure],
    });
    expect(summarizeEditedFiles([script])).toEqual([
      { path: "src/nested.ts", file: "nested.ts", added: 1, removed: 1 },
    ]);

    // Real wakeSection output extracts the actual message after Text: for both plugin wakes and self-handoffs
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

  it("attributes Codex added and updated files in multi-file fileChange and labels write-only edits without New/Create", () => {
    const turns = codexTurns(
      [
        {
          id: "t-add",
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
                  path: "new.ts",
                  kind: { type: "add" },
                  diff: "export const a = 1;\n",
                },
                {
                  path: "b.ts",
                  kind: { type: "update" },
                  diff: "@@ -1 +1 @@\n-x\n+y\n",
                },
              ],
            },
          ],
        },
      ],
      { channelId: "c" },
    );
    const items = turns[0]?.items ?? [];
    expect(
      summarizeEditedFiles(items).map((f) => [f.path, f.added, f.removed]),
    ).toEqual([
      ["new.ts", 1, 0],
      ["b.ts", 1, 1],
    ]);

    const writeTool = tool({
      kind: "edit",
      title: "Write",
      paths: ["existing.ts"],
      diffs: [{ path: "existing.ts", newText: "updated" }],
    });
    expect(humanizeTool(writeTool).verb).toBe("Write");
    expect(computeDiffSummary(writeTool).hunks[0]?.isNew).toBe(false);

    const plainOutputEdit = tool({
      kind: "edit",
      title: "Edit",
      paths: ["src/a.ts"],
      output: "The file src/a.ts has been updated.\nLine 1\nLine 2",
    });
    expect(computeDiffSummary(plainOutputEdit)).toEqual({
      added: 0,
      removed: 0,
      hunks: [],
    });
  });
});
