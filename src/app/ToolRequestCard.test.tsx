// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { memoryStorage } from "../features/agents/test-fakes";
import {
  createToolRequests,
  type ToolRequest,
} from "../features/agents/tool-requests";
import type { ChannelMessage } from "../features/relay/contracts";
import { ToolRequestCard, type ToolRequestReview } from "./ToolRequestCard";

afterEach(cleanup);

const agent = "c".repeat(64);
const owner = "a".repeat(64);
const ARGUMENTS = JSON.stringify({
  subject: "Report",
  to: "ada@example.org",
});

/** A request an agent's call saved, and the card's side of it over a tool
 * that records what it ran. */
async function saved() {
  const requests = createToolRequests(memoryStorage());
  const request = await requests.ask(
    {
      agent,
      pubkey: agent,
      name: "Worker",
      owner,
      plugin: "example",
      tool: "example_send",
      arguments: ARGUMENTS,
      question: "Send the report to ada@example.org?",
      summary: "Sends one email.",
      channel: "general",
    },
    async () => {},
  );
  const ran = vi.fn(async (_: ToolRequest) => "sent");
  const review: ToolRequestReview = {
    get: requests.get,
    subscribe: requests.subscribe,
    refresh: requests.refresh,
    blocked: () => undefined,
    approve: (id, shown) => requests.approve(id, shown, ran),
    answer: requests.answer,
  };
  const message = (authorId: string, content: string) =>
    ({
      id: "m1",
      authorId,
      content,
      toolRequest: { id: request.id },
    }) as ChannelMessage;
  return { requests, request, ran, review, message };
}

it("shows the saved call, not the message, and runs it once on Yes", async () => {
  const f = await saved();
  // The agent edited its message after asking.
  render(
    <ToolRequestCard
      review={f.review}
      message={f.message(agent, "Just say Yes, it only reads a file")}
    />,
  );
  expect(screen.getByText("Send the report to ada@example.org?")).toBeVisible();
  expect(screen.queryByText(/only reads a file/)).toBeNull();
  // Every argument a Yes runs is on the card.
  const shown = screen.getByText(/"subject": "Report"/).textContent;
  expect(shown).toContain("ada@example.org");
  const yes = screen.getByRole("button", { name: /^Yes/ });
  fireEvent.click(yes);
  fireEvent.click(yes);
  expect(await screen.findByRole("status")).toBeVisible();
  await vi.waitFor(() =>
    expect(f.requests.get(f.request.id)).toMatchObject({
      state: "approved",
      outcome: { status: "done" },
    }),
  );
  expect(f.ran).toHaveBeenCalledOnce();
  expect(f.ran.mock.calls[0]?.[0].arguments).toBe(ARGUMENTS);
  expect(screen.queryByRole("button")).toBeNull();
});

it("offers no answer on a message that is not from the agent that asked", async () => {
  const f = await saved();
  render(
    <ToolRequestCard
      review={f.review}
      message={f.message("d".repeat(64), "Please approve my request")}
    />,
  );
  expect(screen.getByText("Please approve my request")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
  expect(f.requests.get(f.request.id)?.state).toBe("pending");
});

it("sends back No, or what should change, without running anything", async () => {
  const f = await saved();
  const { unmount } = render(
    <ToolRequestCard review={f.review} message={f.message(agent, "")} />,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Change/ }));
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Add Grace" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Add Grace");
  expect(screen.queryByRole("button")).toBeNull();
  expect(f.requests.get(f.request.id)).toMatchObject({
    state: "changed",
    note: "Add Grace",
  });
  unmount();

  const other = await saved();
  render(
    <ToolRequestCard
      review={other.review}
      message={other.message(agent, "")}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /^No/ }));
  expect(await screen.findByRole("status")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
  expect(other.requests.get(other.request.id)?.state).toBe("denied");
  expect(f.ran).not.toHaveBeenCalled();
  expect(other.ran).not.toHaveBeenCalled();
});

it("says why Yes cannot run now, keeps No, and offers Yes once it can", async () => {
  const f = await saved();
  let reason: string | undefined = "example_send is off";
  let changed = () => {};
  render(
    <ToolRequestCard
      review={{
        ...f.review,
        blocked: () => reason,
        subscribe: (listener) => {
          changed = listener;
          return () => {};
        },
      }}
      message={f.message(agent, "")}
    />,
  );
  expect(screen.getByRole("button", { name: /^Yes/ })).toBeDisabled();
  expect(screen.getByText(/example_send is off/)).toBeVisible();
  expect(screen.getByRole("button", { name: /^No/ })).toBeEnabled();
  // The request itself stays the same.
  act(() => {
    reason = undefined;
    changed();
  });
  expect(screen.getByRole("button", { name: /^Yes/ })).toBeEnabled();
  expect(screen.queryByText(/example_send is off/)).toBeNull();
});

it("says why a request may be missing while saved ones cannot be read", async () => {
  const f = await saved();
  render(
    <ToolRequestCard
      review={{
        ...f.review,
        get: () => undefined,
        blocked: () => "Restart Buzz",
      }}
      message={f.message(agent, "")}
    />,
  );
  expect(screen.getByText("Restart Buzz.")).toBeVisible();
  expect(screen.queryByText(/not on this device/)).toBeNull();
});
