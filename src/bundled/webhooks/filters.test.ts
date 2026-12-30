import { expect, it } from "vitest";
import {
  buildFilter,
  githubFilter,
  parseBuildFilter,
  parseGitHubFilter,
} from "./filters";
import { evaluatePreview } from "./preview";

it("matches the selected Buildkite pipeline, exact branch and displayed build result", () => {
  const filter = {
    pipelines: [
      "https://buildkite.com/example-org/checkout/builds/42?tab=jobs",
      "billing",
    ],
    branch: 'feature/"quoted" && true',
    result: "failed",
  };
  const matches = (
    result: string,
    state: string,
    blocked = false,
    branch = filter.branch,
    slug = "checkout",
  ) =>
    evaluatePreview({
      provider: "buildkite",
      expression: buildFilter({ ...filter, result }),
      sample: JSON.stringify({
        event: "build.finished",
        pipeline: { slug },
        build: { state, blocked, branch },
      }),
    });
  expect(matches("failed", "failed", false, filter.branch, "billing")).toEqual({
    messageData: "true",
  });
  expect(matches("failed", "failed")).toEqual({ messageData: "true" });
  expect(matches("failed", "failed", false, "main")).toEqual({
    messageData: "false",
  });
  expect(matches("failed", "failed", false, filter.branch, "other")).toEqual({
    messageData: "false",
  });
  expect(matches("failed", "passed")).toEqual({ messageData: "false" });
  expect(matches("passed", "passed", true)).toEqual({ messageData: "false" });
  expect(matches("blocked", "passed", true)).toEqual({ messageData: "true" });
  expect(matches("blocked", "blocked")).toEqual({ messageData: "true" });
  expect(matches("", "passed")).toEqual({ messageData: "true" });
  const saved = buildFilter(filter);
  expect(parseBuildFilter(saved)).toEqual({
    ...filter,
    pipelines: ["checkout", "billing"],
  });
  const single = buildFilter({
    ...filter,
    pipelines: ["checkout", "https://buildkite.com/example-org/checkout"],
  });
  expect(single).toContain('payload.pipeline.slug == "checkout"');
  expect(parseBuildFilter(single)).toEqual({
    ...filter,
    pipelines: ["checkout"],
  });
  expect(parseBuildFilter(`${saved} && false`)).toBeUndefined();
  expect(
    buildFilter({
      ...filter,
      pipelines: ["checkout", "https://buildkite.com/example-org/"],
    }),
  ).toBe("");
});

it("filters GitHub actions by repository without interpreting custom rules as presets", () => {
  const expression = githubFilter("example-org/app", "pull_request.opened");
  const match = (action: string) =>
    evaluatePreview({
      provider: "github",
      expression,
      sample: JSON.stringify({
        repository: { full_name: "example-org/app" },
        action,
      }),
    });
  expect(match("opened")).toEqual({ messageData: "true" });
  expect(match("closed")).toEqual({ messageData: "false" });
  expect(parseGitHubFilter(expression)).toMatchObject({
    repo: "example-org/app",
    event: "pull_request.opened",
  });
  expect(parseGitHubFilter(`${expression} || true`)).toBeUndefined();
});
