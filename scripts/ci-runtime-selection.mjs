// Decides whether a change can affect any CI lane. Pull requests pass the
// files dorny/paths-filter lists from GitHub's PR diff; every other event, and
// a pull request too large to list, runs everything. Only documentation that
// no code reads skips the lanes.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Above this many files ci.yml doesn't list them: the list travels in one
// environment variable, which Linux caps at 128 KiB. Keep the two in step.
export const listLimit = 1000;
// Documentation that code reads is runtime input.
// scripts/ci-selection.test.mjs fails when one is missing.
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

const isDoc = (file) =>
  (/^[^/]+\.md$/.test(file) && file !== "NOTICE.md") ||
  (file.startsWith("docs/") && !runtimeDocs.has(file)) ||
  file.startsWith(".github/ISSUE_TEMPLATE/") ||
  repoDocs.has(file);

export const select = (files) => ({
  runtime: files.some((file) => !isDoc(file)),
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let lanes = { runtime: true };
  if (process.env.GITHUB_EVENT_NAME === "pull_request") {
    const event = JSON.parse(
      readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"),
    );
    const count = event.pull_request.changed_files;
    assert.ok(
      Number.isSafeInteger(count) && count >= 0,
      "Invalid PR changed_files",
    );
    if (count < listLimit) {
      const files = JSON.parse(process.env.CHANGED_FILES);
      assert.ok(
        Array.isArray(files) && (files.length > 0 || count === 0),
        "Invalid changed file list",
      );
      lanes = select(files);
    }
  }
  for (const [lane, selected] of Object.entries(lanes))
    appendFileSync(process.env.GITHUB_OUTPUT, `${lane}=${selected}\n`);
}
