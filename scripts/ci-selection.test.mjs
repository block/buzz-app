import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { listLimit, select } from "./ci-runtime-selection.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file) => readFileSync(join(root, file), "utf8");
const workflow = parse(read(".github/workflows/ci.yml"));

it.each([
  [
    "documentation",
    ["README.md", "docs/releases.md", "docs/nips/NIP-PS.md"],
    false,
  ],
  [
    "repository templates",
    [".github/ISSUE_TEMPLATE/bug-report.md", ".github/CODEOWNERS"],
    false,
  ],
  ["frontend", ["src/features/messages/ui/Message.tsx"], true],
  ["frontend and docs", ["src/app/App.tsx", "AGENTS.md"], true],
  ["Tauri", ["src-tauri/src/lib.rs"], true],
  ["workflow", [".github/workflows/ci.yml"], true],
  ["notice copied into builds", ["NOTICE.md"], true],
  ["docs the app imports", ["docs/buzz-help.md"], true],
  ["nothing", [], false],
])("selects lanes for %s", (_, files, runtime) => {
  expect(select(files)).toEqual({ runtime });
});

// Code, not tests: a test naming a doc as data doesn't make it an input.
it("runs every lane for each doc that code reads", () => {
  const code = execFileSync(
    "git",
    ["ls-files", "--", "*.ts", "*.tsx", "*.mjs", "*.rs"],
    {
      cwd: root,
      encoding: "utf8",
    },
  )
    .split("\n")
    .filter((file) => file && !/\.test\.[^/]+$/.test(file));
  const docs = code
    .flatMap((file) =>
      [
        ...read(file).matchAll(
          /["'`]((?:\.\.?\/)*(?:docs\/[\w./-]+\.md|\.github\/(?:CODEOWNERS|PULL_REQUEST_TEMPLATE\.md|ISSUE_TEMPLATE\/[\w.-]+)|[\w.-]+\.md))(?:\?raw)?["'`]/g,
        ),
      ]
        // A bare name like "README.md" is prose; a read names a path.
        .filter(([, path]) => path.includes("/"))
        .map(([, path]) =>
          path.startsWith(".")
            ? relative(root, join(root, dirname(file), path))
            : path,
        ),
    )
    .filter((path) => existsSync(join(root, path)));
  expect(docs).toContain("docs/configuration.md");
  for (const path of docs)
    expect(select([path]), path).toEqual({ runtime: true });
});

it("gates every lane on the selection job", () => {
  const lanes = workflow.jobs.required.needs.filter((job) => job !== "changes");
  for (const job of lanes) {
    expect(workflow.jobs[job].needs, job).toContain("changes");
    expect(workflow.jobs[job].if, job).toBe(
      "needs.changes.outputs.runtime == 'true'",
    );
  }
});

it("lists files only below the script's limit", () => {
  const filter = workflow.jobs.changes.steps.find(
    (step) => step.id === "filter",
  );
  expect(filter.if).toBe(
    `github.event_name == 'pull_request' && github.event.pull_request.changed_files < ${listLimit}`,
  );
});
