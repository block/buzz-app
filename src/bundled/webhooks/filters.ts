import { summarizePagerDutyFilter } from "./pagerduty-filter";
import { buildBlocked } from "./providers";

export const FILTER_MODES = [
  ["buildkite", "Buildkite builds"],
  ["pagerduty", "PagerDuty incidents"],
  ["github", "GitHub events"],
  ["all", "All events"],
  ["custom", "Custom expression"],
] as const;

export const RESULTS = [
  ["failed", "Failed builds"],
  ["blocked", "Blocked builds"],
  ["passed", "Passed builds"],
  ["canceled", "Canceled builds"],
  ["skipped", "Skipped builds"],
  ["", "Any result"],
] as const;

export type BuildFilter = {
  pipeline: string;
  branch: string;
  result: string;
};

export function pipelineSlug(text: string) {
  const value = text.trim();
  const url =
    /^https:\/\/buildkite\.com\/[\w-]+\/([\w-]+)(?:\/builds(?:\/\d+)?)?\/?(?:[?#].*)?$/i.exec(
      value,
    );
  return url?.[1] ?? (/^[\w-]+$/.test(value) ? value : "");
}

export function buildFilter({ pipeline, branch, result }: BuildFilter) {
  const slug = pipelineSlug(pipeline);
  if (!slug) return "";
  const clauses = [
    'event.provider == "buildkite"',
    `payload.pipeline.slug == ${JSON.stringify(slug)}`,
  ];
  if (branch.trim())
    clauses.push(
      `has(payload.build.branch) && payload.build.branch == ${JSON.stringify(branch.trim())}`,
    );
  if (result === "blocked") clauses.push(buildBlocked);
  else if (result)
    clauses.push(
      `!${buildBlocked} && payload.build.state == ${JSON.stringify(result)}`,
    );
  return clauses.join(" && ");
}

// Only reopen exact templates. Editing a hand-written rule through the
// simplified fields could silently drop conditions.
const BUILD =
  /^event\.provider == "buildkite" && payload\.pipeline\.slug == "([\w-]+)"(?: && has\(payload\.build\.branch\) && payload\.build\.branch == ("(?:[^"\\]|\\.)*"))?(.*)$/;
export function parseBuildFilter(source: string): BuildFilter | undefined {
  const match = BUILD.exec(source);
  if (!match?.[1]) return;
  try {
    const branch = match[2] ? JSON.parse(match[2]) : "";
    for (const [result] of RESULTS) {
      const filter = { pipeline: match[1], branch, result };
      if (buildFilter(filter) === source) return filter;
    }
  } catch {}
}

export const GITHUB_EVENTS = [
  ["pull_request.opened", "New pull requests"],
  ["pull_request.closed", "Closed or merged pull requests"],
  ["issues.opened", "New issues"],
  ["push", "Pushes"],
  ["", "Any event"],
] as const;

export function githubFilter(repo: string, event: string) {
  const name = repo.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(name)) return "";
  return (
    `event.provider == "github" && has(payload.repository) && payload.repository.full_name == "${name}"` +
    (event ? ` && event.type == ${JSON.stringify(event)}` : "")
  );
}

export function parseGitHubFilter(source: string) {
  const repo = /payload\.repository\.full_name == "([\w.-]+\/[\w.-]+)"/.exec(
    source,
  )?.[1];
  if (!repo) return;
  for (const [event, label] of GITHUB_EVENTS)
    if (githubFilter(repo, event) === source) return { repo, event, label };
}

export function summarizeFilter(source: string) {
  if (source === "true") return "All events";
  const build = parseBuildFilter(source);
  if (build) {
    const label = RESULTS.find(([result]) => result === build.result)?.[1];
    return [build.pipeline, build.branch || "Any branch", label].join(" · ");
  }
  const github = parseGitHubFilter(source);
  if (github) return `${github.repo} · ${github.label}`;
  return summarizePagerDutyFilter(source) ?? "Custom expression";
}
