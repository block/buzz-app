// @vitest-environment jsdom
import { stubAvatarBrowserApis } from "../../features/agents/avatar-testing";
import { composerDOMFixture } from "../../features/messages/composer-testing";
import { createRelaySession } from "../../features/relay/session";
import {
  keypair,
  message,
  threadWindowQuery,
} from "../../features/relay/testing";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { PanelMediaCard } from "./PanelMediaCard";
import type { PanelContext } from "../../features/panels/service";

let captured: PanelContext | undefined;
vi.mock("../../features/panels/PanelCard", () => ({
  PanelCard: ({ context }: { context: PanelContext }) => {
    captured = context;
    return <div>Files</div>;
  },
}));
stubAvatarBrowserApis();
composerDOMFixture();
it("opens the shared viewer and retires captured actions when hidden or unmounted", async () => {
  const viewer = keypair(),
    relay = keypair();
  const scope = "https://relay.example";
  const url = "https://example.com/photo.png";
  const target = "example-plugin://task/123";
  const root = message(viewer, "channel", "Photo", 1, [
    ["imeta", `url ${url}`, "m image/png"],
  ]);
  const reply = message(viewer, "channel", `[Task](${target})`, 2, [
    ["e", root.id, "", "reply"],
  ]);
  const owner = createRelaySession({
    viewer: viewer.pubkey,
    relayAuthor: relay.pubkey,
    scope,
    media: (url) => url,
    async query(filters) {
      return (
        threadWindowQuery({ relay, scope, viewer: viewer.pubkey }, filters, [
          root,
          reply,
        ]) ?? [root, reply]
      );
    },
  });
  try {
    let active = true;
    const props = {
      session: owner.session,
      scope,
      channelId: "channel",
      channelName: "Channel",
      panel: {},
      target: "channel",
      close: vi.fn(),
      context: {
        channelId: "channel",
        canOpen: (value: string) => value === target,
        open: (value: string) => value === target,
      },
      isActive: () => true,
    } as unknown as ComponentProps<typeof PanelMediaCard>;
    const view = render(<PanelMediaCard {...props} />);
    const attachment = {
      url,
      kind: "image" as const,
      name: "photo.png",
    };
    const old = captured;
    if (!old) throw new Error("Panel context missing");
    act(() => {
      expect(old.openMedia?.(root.id, attachment)).toBe(true);
    });
    const link = await screen.findByRole("link", { name: "Task" });
    expect(link.getAttribute("href")).toBe(target);
    fireEvent.click(link);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      old.openMedia?.(root.id, attachment);
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    active = false;
    view.rerender(<PanelMediaCard {...props} isActive={() => active} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(old.openMedia?.(root.id, attachment)).toBe(false);
    active = true;
    view.rerender(<PanelMediaCard {...props} isActive={() => active} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      captured?.openMedia?.(root.id, { ...attachment, kind: "file" }),
    ).toBe(false);
    view.unmount();
    expect(old.openMedia?.(root.id, attachment)).toBe(false);
  } finally {
    owner.dispose();
  }
});
