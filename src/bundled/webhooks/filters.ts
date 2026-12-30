import {
  parsePagerDutyFilter,
  summarizePagerDutyFilter,
} from "./pagerduty-filter";
import { buildBlocked } from "./providers";

export const FILTER_SERVICES = [
  ["buildkite", "Buildkite"],
  ["pagerduty", "PagerDuty"],
  ["github", "GitHub"],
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
  pipelines: readonly string[];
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

export function buildFilter({ pipelines, branch, result }: BuildFilter) {
  const slugs = [...new Set(pipelines.map(pipelineSlug))];
  if (!slugs.length || slugs.includes("")) return "";
  const clauses = [
    'event.provider == "buildkite"',
    slugs.length === 1
      ? `payload.pipeline.slug == ${JSON.stringify(slugs[0])}`
      : `payload.pipeline.slug in ${JSON.stringify(slugs)}`,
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
  /^event\.provider == "buildkite" && payload\.pipeline\.slug (?:== "([\w-]+)"|in (\["[\w-]+"(?:,"[\w-]+")+\]))(?: && has\(payload\.build\.branch\) && payload\.build\.branch == ("(?:[^"\\]|\\.)*"))?/;
export function parseBuildFilter(source: string): BuildFilter | undefined {
  const match = BUILD.exec(source);
  if (!match) return;
  try {
    const pipelines: string[] = match[1]
      ? [match[1]]
      : JSON.parse(match[2] ?? "[]");
    const branch = match[3] ? JSON.parse(match[3]) : "";
    for (const [result] of RESULTS) {
      const filter = { pipelines, branch, result };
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
    return [
      label,
      build.pipelines.join(", "),
      build.branch || "Any branch",
    ].join(" · ");
  }
  const github = parseGitHubFilter(source);
  if (github) return `${github.label} · ${github.repo}`;
  return summarizePagerDutyFilter(source);
}

// Describe the saved expression as well as the live draft. Only the exact
// templates above can be explained without guessing at custom conditions.
const buildResult: Record<string, string> = {
  failed: "fails",
  blocked: "is blocked",
  passed: "passes",
  canceled: "is canceled",
  skipped: "is skipped",
  "": "finishes",
};
const githubEvent: Record<string, string> = {
  "pull_request.opened": "a pull request opens",
  "pull_request.closed": "a pull request closes or merges",
  "issues.opened": "an issue opens",
  push: "someone pushes changes",
  "": "an event arrives",
};
const alternatives = new Intl.ListFormat("en", { type: "disjunction" });

export function describeDelivery(source: string, channel: string) {
  const posts = `Posts in ${channel}`;
  if (source === "true")
    return `${posts} for every event this integration sends.`;
  const build = parseBuildFilter(source);
  if (build)
    return `${posts} when ${alternatives.format(build.pipelines)} ${buildResult[build.result]} on ${build.branch || "any branch"}.`;
  const github = parseGitHubFilter(source);
  if (github)
    return `${posts} when ${githubEvent[github.event]} in ${github.repo}.`;
  const pager = parsePagerDutyFilter(source);
  if (pager) {
    const incident = pager.urgency
      ? `a ${pager.urgency}-urgency incident`
      : "an incident";
    const when = pager.events
      ? `is ${alternatives.format(pager.events.split(",").map((type) => type.replace("incident.", "")))}`
      : "changes";
    const services = pager.services.length
      ? ` for ${alternatives.format(pager.services)}`
      : "";
    const teams = pager.teams.length
      ? ` on ${alternatives.format(pager.teams)}`
      : "";
    return `${posts} when ${incident}${services}${teams} ${when} in PagerDuty.`;
  }
  return `${posts} when an event matches your advanced rule.`;
}
