import { expect, it, vi } from "vitest";
import {
  createConversationFocus,
  type FocusedConversation,
} from "./conversation-focus";
import { focusedConversation } from "./useConversationFocus";

const scope = { viewer: "a".repeat(64), communityOrigin: "https://relay.test" };
const inView = (channelId: string): FocusedConversation => ({
  scope,
  channelId,
  pane: "main",
});

it("announces only real changes and ignores a replaced source's retirement", () => {
  const focus = createConversationFocus();
  const changed = vi.fn();
  focus.service.subscribe(changed);
  let shown = inView("alpha");
  const first = focus.publish({ focus: () => shown, openInSide: () => true });
  expect(focus.service.snapshot()).toEqual(inView("alpha"));
  expect(changed).toHaveBeenCalledTimes(1);
  // An equal value read again is not a change.
  shown = inView("alpha");
  first.changed();
  expect(changed).toHaveBeenCalledTimes(1);
  // A later page replaces it; the earlier one retiring leaves it in place.
  const open = vi.fn(() => true);
  const second = focus.publish({
    focus: () => inView("beta"),
    openInSide: open,
  });
  first.retire();
  first.changed();
  expect(focus.service.snapshot()).toEqual(inView("beta"));
  expect(changed).toHaveBeenCalledTimes(2);
  expect(focus.service.openInSide({ scope, channelId: "gamma" })).toBe(true);
  expect(open).toHaveBeenCalledWith("gamma");
  second.retire();
  expect(focus.service.snapshot()).toBeUndefined();
  expect(changed).toHaveBeenCalledTimes(3);
  expect(focus.service.openInSide({ scope, channelId: "gamma" })).toBe(false);
  expect(open).toHaveBeenCalledTimes(1);
});

it("reports the visible tab or inline thread in focus order", () => {
  const inline = { channelId: "linked", threadId: "inline-root" };
  const tabs = {
    tabs: [
      { id: "side", kind: "conversation", channelId: "side-chat" },
      {
        id: "main",
        kind: "thread",
        channelId: "main-chat",
        messageId: "main-root",
        rootId: "main-root",
        pane: "main",
      },
    ],
    selected: "side",
    mainSelected: "main",
    paneOpen: true,
    setTabs: vi.fn(),
    select: vi.fn(),
    selectMain: vi.fn(),
  } as const;

  expect(focusedConversation(scope, "home", tabs, "side", inline)).toEqual({
    scope,
    channelId: "side-chat",
    pane: "side",
  });
  expect(focusedConversation(scope, "home", tabs, "main", inline)).toEqual({
    scope,
    channelId: "main-chat",
    threadId: "main-root",
    pane: "main",
  });
  expect(
    focusedConversation(
      scope,
      "home",
      { ...tabs, paneOpen: false, mainSelected: undefined },
      "side",
      inline,
    ),
  ).toEqual({ scope, pane: "main", ...inline });
});
