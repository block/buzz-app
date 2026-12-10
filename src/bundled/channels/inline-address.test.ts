import { describe, expect, it } from "vitest";
import {
  type OpenTarget,
  parseOpenTarget,
} from "../../features/navigation/targets";
import {
  type ConversationTarget,
  canonicalInline,
  inlineDismissal,
  inlineToTab,
  layerDismissal,
  layerVisit,
  linkedInline,
  routedInline,
} from "./inline-address";

const scope = {
  viewer: "a".repeat(64),
  communityOrigin: "https://example.org",
};
const root = "b".repeat(64);
const reply = "c".repeat(64);
const conversation: ConversationTarget = {
  version: 1,
  kind: "conversation",
  scope,
  channelId: "alpha",
};
const inline = { ...conversation, inline: root };
const shown = "shown";
const elsewhere: OpenTarget = {
  ...conversation,
  channelId: "beta",
  inline: root,
};

describe("inline address", () => {
  it("closes the inline thread with a layer over it, keeping one over the conversation", () => {
    const over = { ...inline, layer: { messageId: reply, rootId: root } };
    const dismissal = inlineDismissal({ id: shown, target: over }, root);
    expect(dismissal?.fallback).toEqual(conversation);
    expect(dismissal?.visits(over, shown)).toBe(true);
    expect(dismissal?.visits(elsewhere, "elsewhere")).toBe(false);
    expect(dismissal?.visits(conversation, "channel")).toBe(false);
    const beside = { ...inline, layer: { messageId: reply } };
    expect(
      inlineDismissal({ id: shown, target: beside }, root)?.fallback,
    ).toEqual({
      ...conversation,
      layer: { messageId: reply },
    });
    expect(
      inlineDismissal({ id: shown, target: conversation }, root),
    ).toBeUndefined();
    // A thread opened at a linked reply closes to an address the navigator
    // accepts: the reply goes with the thread that named it.
    const atReply = { ...inline, inlineMessage: reply };
    const closed = inlineDismissal({ id: shown, target: atReply }, root);
    expect(closed?.visits(atReply, shown)).toBe(true);
    expect(parseOpenTarget(closed?.fallback)).toEqual(conversation);
  });

  it("closes a thread opened from a page back to that page", () => {
    const opener: OpenTarget = {
      version: 1,
      kind: "page",
      pluginId: "example.tasks",
      pageId: "task",
    };
    const opened = { ...inline, inlineMessage: reply };
    const closed = (visit: OpenTarget, current: OpenTarget = opened) =>
      inlineDismissal({ id: shown, target: current }, root, false, () => visit)
        ?.fallback;
    expect(closed(opener)).toBe(opener);
    // Home and a Channels visit only open a conversation, as one a cold link
    // was pushed over before it resolved: the thread's conversation stays.
    // So it does beneath another conversation, or with a layer left over it.
    for (const visit of [
      { version: 1, kind: "home" },
      {
        version: 1,
        kind: "page",
        pluginId: "buzz.channels",
        pageId: "channels",
      },
      { version: 1, kind: "plugin", pluginId: "buzz.channels" },
      elsewhere,
    ] satisfies OpenTarget[])
      expect(parseOpenTarget(closed(visit))).toEqual(conversation);
    const layered = { ...inline, layer: { messageId: reply } };
    expect(closed(opener, layered)).toEqual({
      ...conversation,
      layer: { messageId: reply },
    });
    const detail = { target: "https://example.org/item" };
    expect(closed(opener, { ...opened, detail })).toEqual({
      ...conversation,
      detail,
    });
  });

  it("keeps the visits of tabs opened beside the inline thread when it closes or moves", () => {
    const other = "d".repeat(64);
    const tab = {
      ...inline,
      messageId: other,
      threadRootId: other,
      messageLink: true as const,
    };
    const earlier = { ...inline, messageId: reply, threadRootId: reply };
    const panel = { ...inline, detail: { target: "https://example.org/item" } };
    const entry = { id: shown, target: tab };
    const closed = inlineDismissal(entry, root, true);
    // The visit on screen leaves; the tab's earlier visit stays for Back.
    expect(closed?.visits(tab, shown)).toBe(true);
    expect(closed?.visits(inline, "sheet")).toBe(true);
    expect(closed?.visits(earlier, "earlier-thread")).toBe(false);
    expect(closed?.visits(panel, "earlier-panel")).toBe(false);
    // The side pane keeps its own selection: the fallback names no tab.
    expect(parseOpenTarget(closed?.fallback)).toEqual(conversation);
    expect(inlineToTab(entry, root)?.visits(earlier, "earlier-thread")).toBe(
      false,
    );
    expect(
      inlineDismissal({ id: shown, target: panel }, root)?.fallback,
    ).toEqual({
      ...conversation,
      detail: panel.detail,
    });
  });

  it("retains a panel visit with a layer on another thread when the sheet closes", () => {
    const panel = { ...inline, detail: { target: "https://example.org/item" } };
    const onSheet = layerVisit(panel, {
      channelId: "alpha",
      rootId: root,
      messageId: reply,
    });
    const onOtherThread = layerVisit(panel, {
      channelId: "beta",
      rootId: "d".repeat(64),
      messageId: reply,
    });
    const closed = inlineDismissal({ id: shown, target: panel }, root);
    expect(closed?.visits(onSheet, "sheet-layer")).toBe(true);
    expect(closed?.visits(onOtherThread, "other-layer")).toBe(false);
    expect(parseOpenTarget(closed?.updateRetained?.(onOtherThread))).toEqual({
      ...conversation,
      detail: panel.detail,
      layer: onOtherThread.layer,
    });
  });

  it("renames a reply's inline visits to its root, and only when they differ", () => {
    const named = { ...conversation, inline: reply };
    const dismissal = canonicalInline(named, reply, root);
    // The linked reply stays named under its verified root.
    expect(dismissal?.fallback).toEqual({ ...inline, inlineMessage: reply });
    expect(dismissal?.visits(named, shown)).toBe(true);
    expect(canonicalInline(inline, root, root)).toBeUndefined();
    // A root a tab already shows goes to that tab, at the linked reply.
    expect(canonicalInline(named, reply, root, true)?.fallback).toEqual({
      ...conversation,
      messageId: reply,
      threadRootId: root,
    });
  });

  it("hands the inline thread to the visit of its tab", () => {
    expect(inlineToTab({ id: shown, target: inline }, root)?.fallback).toEqual({
      ...conversation,
      messageId: root,
      threadRootId: root,
    });
    expect(
      inlineToTab({ id: shown, target: conversation }, root),
    ).toBeUndefined();
  });

  it("resolves a routed thread to its conversation with the thread inline at the linked reply", () => {
    expect(
      routedInline(
        { ...conversation, messageId: reply, threadRootId: root },
        root,
      ),
    ).toEqual({ ...inline, inlineMessage: reply });
    expect(
      routedInline(
        { ...conversation, messageId: root, threadRootId: root },
        root,
      ),
    ).toEqual(inline);
    // A link with no hint names its message until the reader reads it.
    expect(routedInline({ ...conversation, messageId: reply }, reply)).toEqual({
      ...conversation,
      inline: reply,
      inlineMessage: reply,
    });
  });

  it("reads a linked thread of another conversation over the one the link was chosen in", () => {
    const link = {
      ...conversation,
      channelId: "beta",
      messageLink: true as const,
    };
    const linked = { ...inline, inlineChannel: "beta" };
    // What the conversation's visit held (a tab beside it) is not carried.
    const shownThread = {
      ...conversation,
      messageId: reply,
      threadRootId: reply,
    };
    expect(
      linkedInline(shownThread, {
        ...link,
        messageId: reply,
        threadRootId: root,
      }),
    ).toEqual({ ...linked, inlineMessage: reply });
    expect(
      linkedInline(shownThread, {
        ...link,
        messageId: root,
        threadRootId: root,
      }),
    ).toEqual(linked);
    // A link with no hint names its message until the reader reads it.
    const bare = linkedInline(conversation, { ...link, messageId: reply });
    expect(bare).toEqual({
      ...conversation,
      inline: reply,
      inlineMessage: reply,
      inlineChannel: "beta",
    });
    expect(parseOpenTarget(bare)).toEqual(bare);
    // The conversation's own threads, and a link to no message, are not it.
    expect(
      linkedInline(conversation, { ...conversation, messageId: reply }),
    ).toBeUndefined();
    expect(linkedInline(conversation, link)).toBeUndefined();
    // The verified root keeps the thread's conversation.
    expect(canonicalInline(bare, reply, root)?.fallback).toEqual({
      ...linked,
      inlineMessage: reply,
    });
    // Its close leaves the conversation as it was. Its tab is beside this
    // conversation, not its address, so moving it there, or finding it
    // there already, leaves the conversation alone too.
    const entry = { id: shown, target: linked };
    expect(parseOpenTarget(inlineDismissal(entry, root)?.fallback)).toEqual(
      conversation,
    );
    expect(inlineToTab(entry, root)?.fallback).toEqual(conversation);
    expect(canonicalInline(bare, reply, root, true)?.fallback).toEqual(
      conversation,
    );
  });

  it("opens a layer over the view it came from and closes it to what was under it", () => {
    const pull = "https://github.com/example-org/project/pull/1";
    const overThread = layerVisit(inline, {
      channelId: "alpha",
      rootId: root,
      target: pull,
      threadId: root,
    });
    expect(overThread).toEqual({
      ...inline,
      layer: { target: pull, threadId: root, rootId: root },
    });
    // Over the conversation it replaces the inline thread.
    expect(
      layerVisit(inline, { channelId: "alpha", messageId: reply }),
    ).toEqual({ ...conversation, layer: { messageId: reply } });
    // A thread tab of another channel is named by its channel.
    expect(
      layerVisit(conversation, {
        channelId: "beta",
        rootId: root,
        messageId: reply,
      }).layer,
    ).toEqual({ messageId: reply, rootId: root, channelId: "beta" });
    const dismissal = layerDismissal(overThread);
    expect(dismissal?.fallback).toEqual(inline);
    expect(dismissal?.visits(overThread, shown)).toBe(true);
    expect(dismissal?.visits(inline, "sheet")).toBe(false);
    expect(layerDismissal(overThread, conversation)?.fallback).toEqual(
      conversation,
    );
    expect(layerDismissal(inline)).toBeUndefined();
    // A send made under details A is still publishing when the reader opens
    // details B: its closing names A, so B stays open.
    const a = { channelId: "alpha", messageId: root };
    const b = { channelId: "alpha", messageId: reply };
    const overA = layerVisit(conversation, a);
    const overB = layerVisit(conversation, b);
    expect(layerDismissal(overA, undefined, a)?.visits(overA, shown)).toBe(
      true,
    );
    expect(layerDismissal(overB, undefined, a)).toBeUndefined();
  });
});
