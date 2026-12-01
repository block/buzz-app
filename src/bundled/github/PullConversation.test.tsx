// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { GitHubError, type GitHubCli } from "./gh";
import { createPanelMemory } from "./panel-memory";
import { PullConversation } from "./PullConversation";

afterEach(cleanup);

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

type Answer = {
  nodes: unknown[];
  before?: string;
  archived?: boolean;
  locked?: boolean;
};
const answer = ({
  nodes,
  before,
  archived = false,
  locked = false,
}: Answer) => ({
  repository: {
    isArchived: archived,
    pullRequest: {
      locked,
      timelineItems: {
        pageInfo: { hasPreviousPage: !!before, startCursor: before ?? null },
        nodes,
      },
    },
  },
});
const comment = (id: string, body: string, extra = {}) => ({
  __typename: "IssueComment",
  id,
  body,
  author: { login: "wes" },
  ...extra,
});
const show = (gh: GitHubCli) =>
  render(
    <PullConversation
      gh={gh}
      url={url}
      pull={{ owner: "block", name: "buzz", number: 7 }}
      subjectId="PR_1"
      version="1"
      memory={createPanelMemory()}
    />,
  );

it("loads earlier activity ahead of what is shown", async () => {
  const user = userEvent.setup();
  const gh = vi.fn(
    async (_query: string, variables: { before: string | null }) =>
      variables.before === "older"
        ? answer({ nodes: [comment("c0", "Earliest")] })
        : answer({ nodes: [comment("c1", "Latest")], before: "older" }),
  ) as unknown as GitHubCli;
  show(gh);
  await screen.findByText("Latest");
  await user.click(
    screen.getByRole("button", { name: "Load earlier activity" }),
  );
  const earliest = await screen.findByText("Earliest");
  expect(
    earliest.compareDocumentPosition(screen.getByText("Latest")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Load earlier activity" }),
  ).not.toBeInTheDocument();
});

it("retries a conversation that failed to load", async () => {
  const user = userEvent.setup();
  let fail = true;
  const gh = vi.fn(async () => {
    if (fail) throw new Error("GitHub did not answer");
    return answer({ nodes: [comment("c1", "Back")] });
  }) as unknown as GitHubCli;
  show(gh);
  await screen.findByRole("alert");
  fail = false;
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Back");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("takes no comments on an archived repository, and notes a locked conversation", async () => {
  const archived = vi.fn(async () =>
    answer({ nodes: [], archived: true }),
  ) as unknown as GitHubCli;
  show(archived);
  await screen.findByText(/This repository is archived/);
  expect(screen.queryByLabelText("Add a comment")).not.toBeInTheDocument();
  cleanup();
  const locked = vi.fn(async () =>
    answer({ nodes: [], locked: true }),
  ) as unknown as GitHubCli;
  show(locked);
  await screen.findByText(/This conversation is locked/);
  expect(screen.getByLabelText("Add a comment")).toBeInTheDocument();
});

it("shows and hides a hidden comment", async () => {
  const user = userEvent.setup();
  const gh = vi.fn(async () =>
    answer({
      nodes: [
        comment("c1", "Buy now", {
          isMinimized: true,
          minimizedReason: "SPAM",
        }),
      ],
    }),
  ) as unknown as GitHubCli;
  show(gh);
  await screen.findByText("This comment was hidden as spam.");
  expect(screen.queryByText("Buy now")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show" }));
  expect(screen.getByText("Buy now")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Hide" }));
  expect(screen.queryByText("Buy now")).not.toBeInTheDocument();
});

it("reads just the comment again when its private media link expires", async () => {
  const image =
    "https://github.com/user-attachments/assets/cd0773ee-9861-46d9-8a0f-352ae951ec7f";
  const signed = (jwt: string) =>
    `https://private-user-images.githubusercontent.com/1/2-cd0773ee-9861-46d9-8a0f-352ae951ec7f.png?jwt=${jwt}`;
  const html = (jwt: string) =>
    `<p><a href="${signed(jwt)}"><img src="${signed(jwt)}" alt="Screenshot"></a></p>`;
  const gh = vi.fn(async (query: string) =>
    query.includes("node(id:")
      ? { node: { bodyHTML: html("2") } }
      : answer({
          nodes: [
            comment("c1", `![Screenshot](${image})`, { bodyHTML: html("1") }),
          ],
        }),
  ) as unknown as GitHubCli;
  show(gh);
  const shot = await screen.findByAltText("Screenshot");
  fireEvent.error(shot);
  fireEvent.error(screen.getByAltText("Screenshot"));
  await waitFor(() =>
    expect(screen.getByAltText("Screenshot")).toHaveAttribute(
      "src",
      signed("2"),
    ),
  );
  const calls = vi.mocked(gh).mock.calls;
  expect(calls.filter(([query]) => query.includes("node(id:"))).toEqual([
    [expect.any(String), { id: "c1" }, expect.any(AbortSignal)],
  ]);
  expect(
    calls.filter(([query]) => query.includes("timelineItems")),
  ).toHaveLength(1);
});

it("loads under StrictMode, which mounts it twice", async () => {
  const gh = vi.fn(async () =>
    answer({ nodes: [comment("c1", "Still here")] }),
  ) as unknown as GitHubCli;
  render(
    <StrictMode>
      <PullConversation
        gh={gh}
        url={url}
        pull={{ owner: "block", name: "buzz", number: 7 }}
        subjectId="PR_1"
        version="1"
        memory={createPanelMemory()}
      />
    </StrictMode>,
  );
  expect(await screen.findByText("Still here")).toBeInTheDocument();
  expect(screen.getByLabelText("Add a comment")).toBeInTheDocument();
});

const panel = (gh: GitHubCli, memory = createPanelMemory(), version = "1") => (
  <PullConversation
    gh={gh}
    url={url}
    pull={{ owner: "block", name: "buzz", number: 7 }}
    subjectId="PR_1"
    version={version}
    memory={memory}
  />
);

it("keeps a draft that is going in from a second panel, and gives it back when it fails", async () => {
  let settle: { resolve(): void; reject(error: Error): void } | undefined;
  const gh = vi.fn(async (query: string) =>
    query.startsWith("mutation")
      ? new Promise<void>((resolve, reject) => {
          settle = { resolve, reject };
        })
      : answer({ nodes: [comment("c1", "Latest")] }),
  ) as unknown as GitHubCli;
  const memory = createPanelMemory();
  memory.setComment(url, "Thanks!");
  render(panel(gh, memory));
  const box = await screen.findByLabelText("Add a comment");
  fireEvent.keyDown(box, { key: "Enter", metaKey: true });
  await waitFor(() => expect(box).toBeDisabled());
  expect(memory.get(url).comment ?? "").toBe("");
  expect(box).toHaveValue("Thanks!");
  settle?.reject(new GitHubError("Something went wrong"));
  await screen.findByText("Something went wrong");
  await waitFor(() => expect(box).toBeEnabled());
  expect(memory.get(url).comment).toBe("Thanks!");
  // A newer draft another panel writes meanwhile survives a failed post…
  fireEvent.keyDown(box, { key: "Enter", metaKey: true });
  await waitFor(() => expect(box).toBeDisabled());
  memory.setComment(url, "Newer");
  settle?.reject(new GitHubError("Something went wrong"));
  await waitFor(() => expect(box).toBeEnabled());
  expect(memory.get(url).comment).toBe("Newer");
  // …and a successful one.
  fireEvent.keyDown(box, { key: "Enter", metaKey: true });
  await waitFor(() => expect(box).toBeDisabled());
  settle?.resolve();
  await waitFor(() => expect(box).toHaveValue(""));
  expect(memory.get(url).comment).toBe("Newer");
});

it("reads the conversation again after a post that timed out, and says it may be in", async () => {
  let reads = 0;
  let reread: (page: unknown) => void = () => {};
  const gh = vi.fn(async (query: string) => {
    if (query.startsWith("mutation"))
      throw new DOMException("signal timed out", "TimeoutError");
    reads += 1;
    const page = answer({ nodes: [comment("c1", "Latest")] });
    return reads === 1
      ? page
      : new Promise((resolve) => {
          reread = () => resolve(page);
        });
  }) as unknown as GitHubCli;
  const memory = createPanelMemory();
  memory.setComment(url, "Thanks!");
  render(panel(gh, memory));
  const box = await screen.findByLabelText("Add a comment");
  fireEvent.keyDown(box, { key: "Enter", metaKey: true });
  await screen.findByText(/may have been posted/);
  await waitFor(() => expect(reads).toBe(2));
  // Still busy while the conversation is read again.
  expect(box).toBeDisabled();
  expect(memory.get(url).comment ?? "").toBe("");
  reread(undefined);
  await waitFor(() => expect(box).toBeEnabled());
  expect(box).toHaveValue("Thanks!");
  expect(memory.get(url).comment ?? "").toBe("");
});

it("drops earlier activity read against a page a refresh has replaced", async () => {
  const user = userEvent.setup();
  let earlier: (page: unknown) => void = () => {};
  let refreshed = false;
  const gh = vi.fn(
    async (_query: string, variables: { before: string | null }) => {
      if (variables.before === "older")
        return new Promise((resolve) => {
          earlier = resolve;
        });
      return refreshed
        ? answer({ nodes: [comment("c9", "Newer")], before: "newer" })
        : answer({ nodes: [comment("c1", "Latest")], before: "older" });
    },
  ) as unknown as GitHubCli;
  const memory = createPanelMemory();
  const { rerender } = render(panel(gh, memory));
  await screen.findByText("Latest");
  await user.click(
    screen.getByRole("button", { name: "Load earlier activity" }),
  );
  refreshed = true;
  rerender(panel(gh, memory, "2"));
  await screen.findByText("Newer");
  earlier(answer({ nodes: [comment("c0", "Earliest")] }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Load earlier activity" }),
    ).toBeEnabled(),
  );
  expect(screen.queryByText("Earliest")).not.toBeInTheDocument();
});

it("says a comment may have been posted after GitHub answers with a 5xx", async () => {
  const gh = vi.fn(async (query: string) => {
    if (query.startsWith("mutation"))
      throw new GitHubError("Server Error (HTTP 502)");
    return answer({ nodes: [comment("c1", "Latest")] });
  }) as unknown as GitHubCli;
  const memory = createPanelMemory();
  memory.setComment(url, "Thanks!");
  render(panel(gh, memory));
  const box = await screen.findByLabelText("Add a comment");
  fireEvent.keyDown(box, { key: "Enter", metaKey: true });
  await screen.findByText(/may have been posted/);
  await waitFor(() => expect(box).toBeEnabled());
  expect(memory.get(url).comment ?? "").toBe("");
});

it("posts once when submitted twice in the same task, or by a held key", async () => {
  const gh = vi.fn(async () =>
    answer({ nodes: [comment("c1", "Latest")] }),
  ) as unknown as GitHubCli;
  const memory = createPanelMemory();
  memory.setComment(url, "Thanks!");
  render(panel(gh, memory));
  const box = await screen.findByLabelText("Add a comment");
  const posts = () =>
    vi
      .mocked(gh)
      .mock.calls.filter(([query]) => String(query).startsWith("mutation"));
  fireEvent.keyDown(box, { key: "Enter", metaKey: true, repeat: true });
  expect(posts()).toHaveLength(0);
  // Both in one task, before React renders the first as busy.
  act(() => {
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
  });
  await waitFor(() => expect(box).toHaveValue(""));
  expect(posts()).toHaveLength(1);
});
