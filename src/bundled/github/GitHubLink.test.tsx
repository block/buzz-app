// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LinkLabelContext } from "../../features/conversation/LinkLabelContext";
import type { GitHubCli } from "./gh";
import { GitHubLink, REST_MS } from "./GitHubLink";
import { createGitHubObjects } from "./object";
import type { PullStates } from "./pull-states";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const states = () =>
  ({ get: vi.fn(), watch: vi.fn(() => () => {}) }) as unknown as PullStates &
    Record<"get" | "watch", ReturnType<typeof vi.fn>>;

it("names a pasted repository link by owner and name, reading nothing", () => {
  const held = states();
  const { container } = render(
    <GitHubLink url="https://github.com/bytedance/deer-flow" states={held} />,
  );
  expect(container).toHaveTextContent(/^bytedance\/deer-flow$/);
  expect(container.querySelector("[data-link-kind]")).toHaveAttribute(
    "data-link-kind",
    "github",
  );
  expect(held.watch).not.toHaveBeenCalled();
});

it("names a pasted commit link by repository and short SHA, reading nothing", () => {
  const held = states();
  const { container } = render(
    <GitHubLink
      url="https://github.com/block/buzz-app/commit/48bea39c89249917574dad33663a1039dc7f5c"
      states={held}
    />,
  );
  expect(container).toHaveTextContent(/^buzz-app@48bea39$/);
  expect(container.querySelector("svg")).toBeInTheDocument();
  expect(held.watch).not.toHaveBeenCalled();
});

it("keeps an authored label on repository and commit links", () => {
  for (const url of [
    "https://github.com/bytedance/deer-flow",
    "https://github.com/block/buzz-app/commit/48bea39",
  ]) {
    const { container, unmount } = render(
      <LinkLabelContext value="the fix">
        <GitHubLink url={url} states={states()} />
      </LinkLabelContext>,
    );
    expect(container).toHaveTextContent(/^the fix$/);
    unmount();
  }
});

it("reads an issue once the pointer rests on its link, not one only passed over", async () => {
  vi.useFakeTimers();
  const gh = vi.fn(async () => ({
    repository: {
      issueOrPullRequest: { __typename: "Issue", title: "A", state: "OPEN" },
    },
  }));
  const objects = createGitHubObjects(gh as unknown as GitHubCli);
  render(
    <GitHubLink
      url="https://github.com/example/project/issues/2"
      states={states()}
      ahead={objects.ahead}
    />,
  );
  const label = screen.getByText(/#2/);
  fireEvent.pointerEnter(label);
  fireEvent.pointerLeave(label);
  await vi.advanceTimersByTimeAsync(REST_MS);
  expect(gh).not.toHaveBeenCalled();
  fireEvent.pointerEnter(label);
  await vi.advanceTimersByTimeAsync(REST_MS);
  expect(gh).toHaveBeenCalledOnce();
  // A modified click opens the browser, and a plain one finds that read.
  fireEvent.pointerDown(label, { metaKey: true });
  fireEvent.pointerDown(label);
  await vi.advanceTimersByTimeAsync(0);
  expect(gh).toHaveBeenCalledOnce();
});
