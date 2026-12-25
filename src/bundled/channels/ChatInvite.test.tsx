// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { RelayData } from "../../features/relay/service";
import { readView } from "../../shared/view-state";
import { ChatInvite } from "./ChatInvite";

const notify = vi.hoisted(() => vi.fn());
vi.mock("../../shared/design-system/ui/Toast", async (original) => ({
  ...(await original<object>()),
  useToastNotification: () => notify,
}));
afterEach(() => {
  cleanup();
  localStorage.clear();
  notify.mockClear();
});

it.each([
  {
    outcome: undefined,
    says: "Morgan was added to this chat.",
    remembered: true,
  },
  // NIP-MA: stored for the membership authority, so no one has joined yet.
  {
    outcome: "requested" as const,
    says: "Addition requested for Morgan.",
    remembered: false,
  },
])(
  "says what adding a person to a private chat did: $says",
  async ({ outcome, says, remembered }) => {
    const viewer = "a".repeat(64);
    const morgan = { pubkey: "b".repeat(64), name: "Morgan" };
    const scope = `https://relay.example.test:${viewer}`;
    const list = {
      status: "ready",
      channels: [
        {
          id: "chat",
          name: "Plans",
          channelType: "solo",
          visibility: "private",
          members: [viewer],
        },
      ],
    };
    const choices = { identities: [] };
    const add = vi.fn(async () => outcome);
    const connection = {
      status: "ready",
      session: {
        scope,
        viewer,
        outbox: { supports: () => true },
        channels: { list: () => list, subscribeList: () => () => {} },
        agentChoices: { snapshot: () => choices, subscribe: () => () => {} },
        memberAdditions: { add },
      },
    };
    const relay = {
      snapshot: () => connection,
      subscribe: () => () => {},
    } as unknown as RelayData;
    const props = { relay, scope, channelId: "chat", recipients: [morgan] };
    render(
      <ChatInvite
        {...(props as unknown as Parameters<typeof ChatInvite>[0])}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add Morgan" }));
    const dialog = await screen.findByRole("alertdialog");
    const confirm = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Add Morgan"),
    );
    if (!confirm) throw new Error("Missing confirmation");
    await user.click(confirm);
    await waitFor(() => expect(notify).toHaveBeenCalledWith(says, "success"));
    expect(notify).toHaveBeenCalledOnce();
    expect(add).toHaveBeenCalledWith("chat", morgan.pubkey);
    expect(readView(scope, "chat:private-history:chat", false)).toBe(
      remembered,
    );
  },
);
