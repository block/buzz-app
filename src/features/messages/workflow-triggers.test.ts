import { expect, it } from "vitest";
import type { ChannelMessage, Profile } from "../relay/contracts";
import { withoutOthersWorkflowTriggers } from "./workflow-triggers";

const owner = "a".repeat(64);
const agent = "b".repeat(64);
const other = "c".repeat(64);
const message = (
  id: string,
  patch: Partial<ChannelMessage> = {},
): ChannelMessage => ({
  id,
  channelId: "channel",
  authorId: "relay",
  createdAt: 100,
  content: id,
  mentions: [],
  attachments: [],
  reactions: [],
  participants: [],
  replyCount: 0,
  ...patch,
});
const profiles = new Map<string, Profile>([
  [agent, { name: "Scout", isAgent: true, ownerPubkey: owner }],
]);
const rows = [
  message("person", { authorId: other }),
  message("owned", { workflowOwnerId: owner }),
  message("agent-owned", { workflowOwnerId: agent }),
  message("others", { workflowOwnerId: other }),
  message("others-thread", { workflowOwnerId: other, replyCount: 2 }),
  message("mentions-owner", { workflowOwnerId: other, mentions: [owner] }),
];
const shown = (viewer: string | undefined) =>
  withoutOthersWorkflowTriggers(rows, viewer, profiles).map((row) => row.id);

it("shows workflow messages only to their owner and their agent's owner", () => {
  expect(shown(owner)).toEqual([
    "person",
    "owned",
    "agent-owned",
    "others-thread",
    // A workflow message addressed to someone shows to them.
    "mentions-owner",
  ]);
  expect(shown(other)).toEqual([
    "person",
    "others",
    "others-thread",
    "mentions-owner",
  ]);
  // A workflow message with a thread stays, so its replies stay reachable.
  expect(shown(undefined)).toEqual(["person", "others-thread"]);
  // Nothing to hide keeps the same rows.
  const plain = [message("person")];
  expect(withoutOthersWorkflowTriggers(plain, other, profiles)).toBe(plain);
});
