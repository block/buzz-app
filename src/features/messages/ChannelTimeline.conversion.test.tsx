// @vitest-environment jsdom
import "../../../tests/sonner-dom";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, type ReactElement, type ReactNode } from "react";
import { ToastProvider } from "../../shared/design-system/ui/Toast";
import { createRelaySession } from "../relay/session";
import type { LiveCallbacks } from "../relay/live";
import {
  conversionNoticeTemplate,
  directMessageConversionTemplate,
} from "../relay/channel-details-protocol";
import {
  completeHeads,
  flush,
  keypair,
  metadata,
  roster,
  scriptedTransport,
  signed,
} from "../relay/testing";
import { ChannelTimeline } from "./ChannelTimeline";

// Render all rows without browser layout.
vi.mock("virtua", async () => {
  const { Children, forwardRef, useImperativeHandle } = await import("react");
  return {
    Virtualizer: forwardRef(function Virtualizer(
      {
        children,
        data = [],
      }: {
        children: ReactNode | ((row: unknown, index: number) => ReactNode);
        data?: readonly unknown[];
      },
      ref,
    ) {
      useImperativeHandle(ref, () => ({
        cache: undefined,
        findItemIndex: () => 0,
        getItemOffset: () => 0,
        scrollOffset: 0,
        scrollSize: 0,
        viewportSize: 0,
        scrollTo() {},
        scrollToIndex() {},
      }));
      return (
        <ol>
          {Children.toArray(
            typeof children === "function" ? data.map(children) : children,
          ).map((child) => (
            <li key={(child as ReactElement).key}>{child}</li>
          ))}
        </ol>
      );
    }),
  };
});

const viewer = keypair(),
  peer = keypair(),
  relay = keypair();
const id = "11111111-1111-4111-8111-111111111111";
const owners: { dispose(): void }[] = [];
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  for (const owner of owners.splice(0)) owner.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("draws the converter's message as the channel's conversion line once the stored conversion proves it", async () => {
  let live: LiveCallbacks | undefined;
  const wire = scriptedTransport(viewer.pubkey, relay.pubkey, {
    scope: "https://relay.example",
  });
  const owner = createRelaySession(
    {
      ...wire.transport,
      subscribe(callbacks) {
        live = callbacks;
        return { update() {}, retry() {}, dispose() {} };
      },
    },
    { outboxStorage: { load: () => [], save() {} } },
  );
  owners.push(owner);
  const notice = signed(peer, {
    ...conversionNoticeTemplate(id, "launch"),
    created_at: 100,
  });
  const stored = signed(
    peer,
    directMessageConversionTemplate(id, "launch", notice),
  );
  owner.session.channels.ensure(id);
  live?.receive([
    roster(relay, id, [viewer.pubkey, peer.pubkey], 1),
    metadata(relay, id, "launch", 1, [["t", "stream"], ["private"]]),
    notice,
  ]);
  completeHeads(wire, relay, [notice]);
  await flush();
  // The page hands the timeline the channel's latest messages.
  const view = () => (
    <StrictMode>
      <ToastProvider>
        <ChannelTimeline
          channelId={id}
          scope="viewer"
          queries={owner.session}
          window={owner.session.channels.window(id)}
          onOpenLink={() => false}
        />
      </ToastProvider>
    </StrictMode>
  );
  const { rerender } = render(view());
  // Unproven, it is the ordinary message its author sent.
  expect(await screen.findByText(notice.content)).toBeInTheDocument();
  // The relay's stored conversion carries this message.
  await waitFor(() => {
    for (const entry of [...wire.pending]) {
      if (!entry.filters.some((filter) => filter.kinds?.includes(9002)))
        continue;
      wire.pending.splice(wire.pending.indexOf(entry), 1);
      entry.respond([stored]);
    }
    // The line speaks of its author, no longer in the author's own words.
    expect(screen.queryByText(notice.content)).toBeNull();
  });
  const line = () => document.querySelector("[data-conversion-row]");
  expect(line()).toBeInTheDocument();
  // A phone or an older build can react to it. A line cannot show that, so
  // it is the ordinary message again while it has a reaction.
  const reaction = signed(viewer, {
    kind: 7,
    content: "+",
    created_at: 101,
    tags: [
      ["h", id],
      ["e", notice.id],
    ],
  });
  live?.receive([reaction]);
  await flush();
  rerender(view());
  expect(await screen.findByText(notice.content)).toBeInTheDocument();
  expect(line()).toBeNull();
  live?.receive([
    signed(viewer, {
      kind: 5,
      content: "",
      created_at: 102,
      tags: [
        ["h", id],
        ["e", reaction.id],
      ],
    }),
  ]);
  await flush();
  rerender(view());
  await waitFor(() => expect(line()).toBeInTheDocument());
  expect(screen.queryByText(notice.content)).toBeNull();
});
