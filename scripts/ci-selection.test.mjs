import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { select } from "./ci-runtime-selection.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const tracked = (...globs) =>
  execFileSync("git", ["ls-files", "--", ...globs], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
// Repository paths a source file names, resolved from the file or the root.
const references = (files, pattern) =>
  files.flatMap((file) =>
    [...readFileSync(join(root, file), "utf8").matchAll(pattern)].map(
      ([, path]) =>
        path.startsWith(".")
          ? relative(root, join(root, dirname(file), path))
          : path,
    ),
  );

it.each([
  [
    "documentation",
    ["README.md", "docs/releases.md", "docs/nips/NIP-PS.md"],
    [],
  ],
  [
    "repository templates",
    [".github/ISSUE_TEMPLATE/bug-report.md", ".github/CODEOWNERS"],
    [],
  ],
  ["frontend", ["src/features/messages/ui/Message.tsx"], ["app"]],
  ["frontend and docs", ["src/app/App.tsx", "AGENTS.md"], ["app"]],
  ["bundled plugin", ["src/bundled/pi/host.ts"], ["app", "native"]],
  [
    "design system",
    ["src/shared/design-system/icons/index.ts"],
    ["app", "native"],
  ],
  ["Tauri", ["src-tauri/src/lib.rs"], ["app", "native"]],
  ["crate", ["crates/pairing/src/lib.rs"], ["app", "native"]],
  ["workflow", [".github/workflows/ci.yml"], ["app", "native"]],
  ["lockfile", ["pnpm-lock.yaml"], ["app", "native"]],
  ["notice copied into builds", ["NOTICE.md"], ["app", "native"]],
  ["docs the app imports", ["docs/buzz-help.md"], ["app", "native"]],
  ["nothing", [], []],
])("selects lanes for %s", (_, files, lanes) => {
  const selected = select(files);
  expect(Object.keys(selected).filter((lane) => selected[lane])).toEqual(lanes);
});

it("runs native lanes for every frontend file Rust reads", () => {
  // Rust names these relative to its file or its crate, so match the part
  // from the root src/ on.
  const read = tracked("*.rs")
    .flatMap((file) => [
      ...readFileSync(join(root, file), "utf8").matchAll(
        /"(?:\.\.\/)+(src\/[^"]+)"/g,
      ),
    ])
    .map(([, path]) => path)
    .filter((path) => existsSync(join(root, path)));
  expect(read.length).toBeGreaterThan(0);
  for (const path of read)
    expect(select([path]), path).toEqual({ app: true, native: true });
});

it("treats every doc that code reads as runtime input", () => {
  const read = references(
    tracked("*.ts", "*.tsx", "*.mjs", "*.rs"),
    /["'`]((?:\.\.\/)*docs\/[\w./-]+\.md)(?:\?raw)?["'`]/g,
  ).filter((path) => existsSync(join(root, path)));
  expect(read.length).toBeGreaterThan(0);
  for (const path of read) expect(select([path]).app, path).toBe(true);
});

it("gates every selected lane on the selection job", () => {
  const { jobs } = parse(
    readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"),
  );
  const lanes = jobs.required.needs.filter((job) => job !== "changes");
  for (const job of lanes) {
    expect(jobs[job].needs, job).toContain("changes");
    expect(jobs[job].if, job).toMatch(
      /^needs\.changes\.outputs\.(app|native) == 'true'$/,
    );
  }
});
