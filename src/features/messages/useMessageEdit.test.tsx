// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import type { ChannelMessage } from "../relay/contracts";
import type { ComposerSession } from "./composer-session";
import { mentionDraft } from "./mention-draft";
import { useMessageEdit } from "./useMessageEdit";

it("opens an edit with a mentioned group's handle as text, never as a person who shares it", () => {
  const person = "b".repeat(64);
  const group = "33333333-3333-4333-8333-333333333333";
  const groups = { groups: [{ id: group, handle: "design" }] };
  const session = {
    profiles: {
      snapshot: () =>
        new Map([
          [
            person,
            {
              name: "Mic",
              verified: { status: "checked", username: "design" },
            },
          ],
        ]),
    },
    agentLibrary: { snapshot: () => ({ identities: [] }) },
    groupMentions: { snapshot: () => groups },
  } as unknown as ComposerSession;
  const row: ChannelMessage = {
    id: "c".repeat(64),
    channelId: "room",
    authorId: "a".repeat(64),
    content: "@design can you look",
    mentions: [person],
    mentionGroups: [group],
    attachments: [],
    participants: [],
    reactions: [],
    replyCount: 0,
    createdAt: 1,
  };
  const { result } = renderHook(() => useMessageEdit(session, () => {}));
  const opened: string[] = [];
  act(() => {
    result.current.start(row, (body) => {
      opened.push(body);
      return mentionDraft(body);
    });
  });
  expect(opened).toEqual(["@design can you look"]);
  cleanup();
});
