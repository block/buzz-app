// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { ChannelLifecycleCapability } from "../../features/relay/channel-lifecycle";
import type { ChannelSummary } from "../../features/relay/contracts";
import {
  ChannelLifecycleActions,
  ChannelUnarchiveButton,
} from "./ChannelLifecycleActions";

afterEach(cleanup);
const viewer = "a".repeat(64),
  other = "b".repeat(64);
const channel = (overrides: Partial<ChannelSummary> = {}): ChannelSummary => ({
  id: "11111111-1111-4111-8111-111111111111",
  name: "Fixture",
  channelType: "stream",
  viewerRole: "member",
  members: [viewer, other],
  owners: [other],
  ...overrides,
});
/** What the channel's current list allows: everything the held state offers. */
const allowed = (channelId: string) => ({
  channelId,
  channelType: "stream" as const,
  canArchive: true,
  canUnarchive: true,
  canDelete: true,
  canLeave: true,
  canHide: false,
});
function session(available = true) {
  const lifecycle = {
    available,
    load: vi.fn<ChannelLifecycleCapability["load"]>(async (id) => allowed(id)),
    run: vi.fn<ChannelLifecycleCapability["run"]>(),
    snapshot: () => ({ status: "ready", hidden: [] }),
    subscribe: () => () => {},
    observeRemoval: () => () => {},
    refreshVisibility: async () => {},
  } satisfies ChannelLifecycleCapability;
  return {
    viewer,
    channelLifecycle: lifecycle,
    profiles: {
      snapshot: () => new Map(),
      subscribe: () => () => {},
      ensure: vi.fn(async () => {}),
    },
  };
}

it.each([true, false])(
  "offers footer Unarchive to an admin only on a supported connection (%s)",
  async (available) => {
    const host = session(available);
    const unarchive = vi.fn();
    render(
      <ChannelUnarchiveButton
        channel={channel({ viewerRole: "admin", archived: true })}
        session={host}
        unarchive={unarchive}
      />,
    );
    const button = screen.queryByRole("button", { name: "Unarchive" });
    expect(!!button).toBe(available);
    if (button) {
      // Held until the channel's current roster has answered, once.
      await waitFor(() => expect(button).toBeEnabled());
      await userEvent.setup().click(button);
      expect(unarchive).toHaveBeenCalledExactlyOnceWith(button);
      expect(host.channelLifecycle.load).toHaveBeenCalledOnce();
    } else expect(host.channelLifecycle.load).not.toHaveBeenCalled();
    expect(host.channelLifecycle.run).not.toHaveBeenCalled();
  },
);

it("offers permitted actions at once and hands the trigger to the existing confirmation, without reading or writing", async () => {
  const host = session();
  const choose = vi.fn();
  render(
    <ChannelLifecycleActions
      channel={channel()}
      session={host}
      choose={choose}
    />,
  );
  const button = screen.getByRole("button", { name: "Leave channel" });
  expect(screen.getAllByRole("button")).toHaveLength(1);
  button.focus();
  await userEvent.setup().keyboard("{Enter}");
  expect(choose).toHaveBeenCalledWith("leave", button);
  expect(host.channelLifecycle.load).not.toHaveBeenCalled();
  expect(host.channelLifecycle.run).not.toHaveBeenCalled();
});
it("lets a last owner archive or delete but omits Leave without an explanation", () => {
  render(
    <ChannelLifecycleActions
      channel={channel({ viewerRole: "owner", owners: [viewer] })}
      session={session()}
      choose={vi.fn()}
    />,
  );
  expect(screen.getAllByRole("button").map((item) => item.textContent)).toEqual(
    ["Archive channel", "Delete channel"],
  );
  expect(
    screen.queryByText("Transfer ownership before leaving the channel."),
  ).toBeNull();
});
it("replaces Archive with Unarchive when the live channel is archived", () => {
  const host = session();
  const view = render(
    <ChannelLifecycleActions
      channel={channel({ viewerRole: "admin" })}
      session={host}
      choose={vi.fn()}
    />,
  );
  expect(screen.getByRole("button", { name: "Archive channel" })).toBeVisible();
  view.rerender(
    <ChannelLifecycleActions
      channel={channel({ viewerRole: "admin", archived: true })}
      session={host}
      choose={vi.fn()}
    />,
  );
  expect(screen.queryByRole("button", { name: "Archive channel" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Unarchive channel" }),
  ).toBeVisible();
});
it("keeps focus in the pane when a role change retires the focused action, unless it moved", async () => {
  const host = session();
  const pane = (role: ChannelSummary["viewerRole"]) => (
    <>
      <aside>
        <button type="button">Settings tab</button>
        <ChannelLifecycleActions
          channel={channel({ viewerRole: role })}
          session={host}
          choose={vi.fn()}
        />
      </aside>
      <input aria-label="Elsewhere" />
    </>
  );
  const archive = async () => {
    const button = screen.getByRole("button", { name: "Archive channel" });
    await waitFor(() => expect(button).toBeEnabled());
    button.focus();
  };
  const view = render(pane("admin"));
  await archive();
  view.rerender(pane("member"));
  expect(screen.queryByRole("button", { name: "Archive channel" })).toBeNull();
  await vi.waitFor(() =>
    expect(screen.getByRole("button", { name: "Settings tab" })).toHaveFocus(),
  );
  view.rerender(pane("admin"));
  await archive();
  screen.getByRole("textbox", { name: "Elsewhere" }).focus();
  view.rerender(pane("member"));
  await Promise.resolve();
  expect(screen.getByRole("textbox", { name: "Elsewhere" })).toHaveFocus();
});
it("holds Archive and Delete until the channel's current roster answers, and drops them when it demotes the viewer", async () => {
  const host = session();
  type Settings = Awaited<ReturnType<ChannelLifecycleCapability["load"]>>;
  let resolve!: (settings: Settings) => void;
  const answer = {
    promise: new Promise<Settings>((done) => {
      resolve = done;
    }),
    resolve: (settings: Settings) => resolve(settings),
  };
  host.channelLifecycle.load.mockReturnValueOnce(answer.promise);
  render(
    <ChannelLifecycleActions
      channel={channel({ viewerRole: "owner", owners: [viewer, other] })}
      session={host}
      choose={vi.fn()}
    />,
  );
  // The held state still shows an admin: offered, but not usable yet, and
  // read once for this channel.
  expect(
    screen.getByRole("button", { name: "Archive channel" }),
  ).toBeDisabled();
  expect(screen.getByRole("button", { name: "Delete channel" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Leave channel" })).toBeEnabled();
  expect(host.channelLifecycle.load).toHaveBeenCalledOnce();
  // The next authority demoted them: the current list says so.
  answer.resolve({
    channelId: channel().id,
    channelType: "stream",
    canArchive: false,
    canUnarchive: false,
    canDelete: false,
    canLeave: true,
    canHide: false,
  });
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Archive channel" }),
    ).toBeNull(),
  );
  expect(screen.queryByRole("button", { name: "Delete channel" })).toBeNull();
  expect(screen.getByRole("button", { name: "Leave channel" })).toBeEnabled();
});
it("offers no Archive or Delete when the current roster can't be read", async () => {
  const host = session();
  host.channelLifecycle.load.mockRejectedValueOnce(
    new Error("Channel membership is changing; refresh and retry"),
  );
  render(
    <ChannelLifecycleActions
      channel={channel({ viewerRole: "owner", owners: [viewer, other] })}
      session={host}
      choose={vi.fn()}
    />,
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Archive channel" }),
    ).toBeNull(),
  );
  expect(screen.queryByRole("button", { name: "Delete channel" })).toBeNull();
});
it("explains an unsupported host without a lookup or write", () => {
  const host = session(false);
  render(
    <ChannelLifecycleActions
      channel={channel()}
      session={host}
      choose={vi.fn()}
    />,
  );
  expect(
    screen.getByText("Channel actions unavailable on this connection"),
  ).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
  expect(host.channelLifecycle.load).not.toHaveBeenCalled();
  expect(host.channelLifecycle.run).not.toHaveBeenCalled();
});

it("renders nothing when no lifecycle actions are permitted", () => {
  const { container } = render(
    <ChannelLifecycleActions
      channel={channel({ members: [other], viewerRole: undefined })}
      session={session()}
      choose={vi.fn()}
    />,
  );
  expect(container).toBeEmptyDOMElement();
});
