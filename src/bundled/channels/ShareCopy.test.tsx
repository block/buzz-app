// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { exactAudience, ShareCopy } from "./ShareCopy";
import type { Navigation } from "../../features/navigation/controller";
import type { RelaySession } from "../../features/relay/session";
import type { ChannelSummary } from "../../features/relay/contracts";

it("queues copied text only for a confirmed private chat with the exact reviewed roster", () => {
  const chat: ChannelSummary = {
    id: "copy",
    name: "Note",
    visibility: "private",
    members: ["a", "me", "b"],
  };
  const allowed = (changes: Partial<ChannelSummary>) =>
    exactAudience({ ...chat, ...changes }, "copy", "me", ["a", "b"]);
  expect(allowed({})).toBe(true);
  for (const change of [
    { id: "source" },
    { visibility: "public" },
    { cached: true },
    { metadataCached: true },
    { pending: true },
    { archived: true },
    { readOnly: true },
    { members: ["a", "b"] },
    { members: ["me", "a", "a"] },
    { members: ["me", "a", "b", "c"] },
    { members: ["me", "a", "c"] },
  ] as const)
    expect(allowed(change)).toBe(false);
  expect(exactAudience({ ...chat, members: ["me"] }, "copy", "me", [])).toBe(
    false,
  );
});

afterEach(cleanup);

function mountShare() {
  const me = "a".repeat(64);
  const bob = { pubkey: "b".repeat(64), name: "Bob" };
  const choices = { selectable: [bob], identities: [] };
  const create = vi.fn(async (_input: { name: string }) => "copy");
  const add = vi.fn(async () => {});
  const send = vi.fn();
  const close = vi.fn();
  const session = {
    viewer: me,
    scope: `wss://relay.example:${me}`,
    agentChoices: { subscribe: () => () => {}, snapshot: () => choices },
    channels: {},
    channelCreation: { create },
    memberAdditions: { add },
    channelWrites: {
      refreshMembership: async () => ({
        id: "copy",
        name: "Note",
        visibility: "private",
        members: [me, bob.pubkey],
      }),
    },
    messages: { send },
  } as unknown as RelaySession;
  render(
    <ShareCopy
      session={session}
      content="Original"
      close={close}
      navigator={
        { open: async () => ({ status: "opened" }) } as unknown as Navigation
      }
      current={() => true}
    />,
  );
  return { create, add, send, close, user: userEvent.setup() };
}

it("retries a copy whose chat was never confirmed, keeping the edits", async () => {
  const h = mountShare();
  h.create.mockRejectedValueOnce(new Error("Relay unavailable."));
  await h.user.click(screen.getByRole("button", { name: "Add Bob" }));
  await h.user.type(screen.getByLabelText("Review the text"), " edited");
  await h.user.click(screen.getByRole("button", { name: "Send copy" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "No message sent. Relay unavailable.",
  );
  expect(screen.getByLabelText("Review the text")).toHaveValue(
    "Original edited",
  );
  await h.user.click(screen.getByRole("button", { name: "Send copy" }));
  await waitFor(() => expect(h.close).toHaveBeenCalledOnce());
  expect(h.send).toHaveBeenCalledExactlyOnceWith("copy", "Original edited", []);
  // One name, so the session resumes an unconfirmed create.
  const [first, second] = h.create.mock.calls.map(([input]) => input.name);
  expect(second).toBe(first);
});

it("offers no second copy once the chat exists", async () => {
  const h = mountShare();
  h.add.mockRejectedValueOnce(new Error("Couldn't add Bob."));
  await h.user.click(screen.getByRole("button", { name: "Add Bob" }));
  await h.user.click(screen.getByRole("button", { name: "Send copy" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Check for an empty chat",
  );
  expect(screen.queryByRole("button", { name: "Send copy" })).toBeNull();
  expect(screen.getByLabelText("Review the text")).toHaveAttribute("readonly");
  expect(h.send).not.toHaveBeenCalled();
});
