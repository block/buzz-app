import { describe, expect, it, vi } from "vitest";
import type { GitHubCli } from "./gh";
import {
  mergeEarlier,
  mergeNewest,
  readTimeline,
  visibleItems,
  type TimelinePage,
} from "./pull-timeline";

const pull = { owner: "block", name: "buzz", number: 7 };
const answer = (nodes: unknown[], before?: string) =>
  vi.fn(async () => ({
    repository: {
      isArchived: false,
      pullRequest: {
        locked: false,
        timelineItems: {
          pageInfo: { hasPreviousPage: !!before, startCursor: before ?? null },
          nodes,
        },
      },
    },
  })) as unknown as GitHubCli;

const review = (id: string, state: string, body: string, inline: number) => ({
  __typename: "PullRequestReview",
  id,
  state,
  body,
  bodyHTML: body,
  url: `https://github.com/block/buzz/pull/7#${id}`,
  submittedAt: "2026-01-01T00:00:00Z",
  author: { login: "hugo", avatarUrl: "https://evil.example/a.png" },
  comments: { totalCount: inline },
});

describe("readTimeline", () => {
  it("shows submitted reviews only, and comment reviews with text or inline comments", async () => {
    const page = await readTimeline(
      answer([
        review("pending", "PENDING", "draft", 2),
        review("empty", "COMMENTED", " ", 0),
        review("inline", "COMMENTED", "", 3),
        review("approved", "APPROVED", "", 0),
        {
          __typename: "IssueComment",
          id: "hidden",
          body: "spam",
          isMinimized: true,
          minimizedReason: "OFF_TOPIC",
          author: null,
        },
        { __typename: "CrossReferencedEvent", id: "private", source: null },
      ]),
      pull,
    );
    expect(page.items.map((item) => item.id)).toEqual([
      "inline",
      "approved",
      "hidden",
    ]);
    expect(page.items[0]).toMatchObject({ kind: "review", inline: 3 });
    // Only GitHub's avatar host loads.
    expect(page.items[0]).toMatchObject({ author: { avatar: undefined } });
    expect(page.items[2]).toMatchObject({
      kind: "comment",
      minimized: "off topic",
      author: { login: "ghost" },
    });
  });
});

describe("visibleItems", () => {
  it("drops the close GitHub records with a merge", async () => {
    const event = (id: string, __typename: string) => ({
      __typename,
      id,
      actor: { login: "will" },
    });
    const { items } = await readTimeline(
      answer([
        event("closed", "ClosedEvent"),
        event("reopened", "ReopenedEvent"),
        event("merged", "MergedEvent"),
        event("closed-by-merge", "ClosedEvent"),
      ]),
      pull,
    );
    expect(visibleItems(items).map((item) => item.id)).toEqual([
      "closed",
      "reopened",
      "merged",
    ]);
  });
});

describe("pages", () => {
  const page = (ids: string[], before?: string): TimelinePage => ({
    items: ids.map((id) => ({
      id,
      kind: "event",
      type: "LabeledEvent",
      actor: { login: "will" },
      text: id,
    })),
    before,
    archived: false,
    locked: false,
  });

  it("keeps earlier pages when the newest is read again", () => {
    const shown = mergeEarlier(page(["c", "d"], "2"), page(["a", "b"], "1"));
    expect(shown.items.map((item) => item.id)).toEqual(["a", "b", "c", "d"]);
    expect(shown.before).toBe("1");
    const read = mergeNewest(shown, page(["d", "e"], "3"));
    expect(read.items.map((item) => item.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
    // Still where the earliest page shown left off.
    expect(read.before).toBe("1");
  });
});
