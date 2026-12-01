// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { GitHubCli } from "./gh";
import { createPanelMemory } from "./panel-memory";
import { PullConversation } from "./PullConversation";

const url = "https://github.com/block/buzz/pull/7";
const timeline = {
  repository: {
    isArchived: false,
    pullRequest: {
      locked: false,
      timelineItems: {
        pageInfo: { hasPreviousPage: false, startCursor: null },
        nodes: [
          {
            __typename: "IssueComment",
            id: "c1",
            body: "Looks good",
            createdAt: "2026-01-01T00:00:00Z",
            author: { login: "hugo" },
          },
        ],
      },
    },
  },
};

it("counts a comment as posted once GitHub takes it, even when reading back fails", async () => {
  let reads = 0;
  const gh = vi.fn(async (query: string) => {
    if (query.startsWith("mutation")) return {};
    reads += 1;
    if (reads > 1) throw new Error("GitHub did not answer");
    return timeline;
  }) as unknown as GitHubCli;
  const memory = createPanelMemory();
  memory.setComment(url, "Thanks!");
  render(
    <PullConversation
      gh={gh}
      url={url}
      pull={{ owner: "block", name: "buzz", number: 7 }}
      subjectId="PR_1"
      version="1"
      memory={memory}
    />,
  );
  expect(await screen.findByText("Looks good")).toBeInTheDocument();
  const box = screen.getByLabelText("Add a comment");
  expect(box).toHaveValue("Thanks!");
  fireEvent.keyDown(box, { key: "Enter", metaKey: true });
  await waitFor(() => expect(box).toHaveValue(""));
  await screen.findByRole("alert");
  expect(memory.get(url).comment).toBeUndefined();
  const posts = vi
    .mocked(gh)
    .mock.calls.filter(([query]) => query.startsWith("mutation"));
  expect(posts).toEqual([
    [
      expect.stringContaining("addComment"),
      { input: { subjectId: "PR_1", body: "Thanks!" } },
    ],
  ]);
  // What was read stays shown.
  expect(screen.getByText("Looks good")).toBeInTheDocument();
});
