// Chooses which CI lanes a change can affect. Pull requests pass the files
// dorny/paths-filter lists from GitHub's PR diff; every other event runs
// everything, so main, the Sunday cache refresh and merge queues keep full
// coverage. When in doubt a file selects more lanes, never fewer.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Documentation that code reads (imports, include_str! or test corpora) is
// runtime input. scripts/ci-selection.test.mjs fails when one is missing.
const runtimeDocs = new Set([
  "docs/buzz-help.md",
  "docs/configuration.md",
  "docs/plugin-authoring-guide.md",
  "docs/plugins.md",
]);
const repoDocs = new Set([
  ".github/CODEOWNERS",
  ".github/PULL_REQUEST_TEMPLATE.md",
]);
// Frontend code that Rust, the Node integration tests or the protected-agent
// suites read. scripts/ci-selection.test.mjs checks Rust's reads against it.
const nativeSources = [
  "src/bundled/",
  "src/shared/design-system/",
  "src/features/agents/gateway/",
  "src/features/archive/",
  "src/features/channel-members/",
  "src/features/channel-templates/",
  "src/features/federated-identity/",
];

const isDoc = (file) =>
  (/^[^/]+\.md$/.test(file) && file !== "NOTICE.md") ||
  (file.startsWith("docs/") && !runtimeDocs.has(file)) ||
  file.startsWith(".github/ISSUE_TEMPLATE/") ||
  repoDocs.has(file);
const isFrontend = (file) =>
  file.startsWith("src/") &&
  !nativeSources.some((prefix) => file.startsWith(prefix));

// app: the JavaScript, browser and perf lanes. native: Rust, the Node
// integration tests and the protected-agent suites.
export function select(files) {
  const runtime = files.filter((file) => !isDoc(file));
  return {
    app: runtime.length > 0,
    native: runtime.some((file) => !isFrontend(file)),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let lanes = { app: true, native: true };
  if (process.env.GITHUB_EVENT_NAME === "pull_request") {
    const event = JSON.parse(
      readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"),
    );
    const count = event.pull_request.changed_files;
    assert.ok(
      Number.isSafeInteger(count) && count >= 0,
      "Invalid PR changed_files",
    );
    const files = JSON.parse(process.env.CHANGED_FILES);
    assert.ok(
      Array.isArray(files) && (files.length > 0 || count === 0),
      "Invalid changed file list",
    );
    // GitHub's PR-files endpoint returns at most 3,000 files. Never use a
    // possibly incomplete list to skip a lane.
    if (count < 3000) lanes = select(files);
  }
  for (const [lane, selected] of Object.entries(lanes))
    appendFileSync(process.env.GITHUB_OUTPUT, `${lane}=${selected}\n`);
}
