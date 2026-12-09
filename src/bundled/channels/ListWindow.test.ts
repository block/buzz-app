import { describe, expect, it } from "vitest";
import type { ChannelSummary } from "../../features/relay/contracts";
import { listMembers } from "./ListWindow";

const channel = (
  id: string,
  channelType: string,
  at: number,
  archived = false,
) =>
  ({
    id,
    name: id,
    channelType,
    lastActivityAt: at,
    createdAt: 0,
    archived,
  }) as unknown as ChannelSummary;

describe("listMembers", () => {
  const channels = [
    channel("old-solo", "solo", 1),
    channel("team", "stream", 5),
    channel("new-solo", "solo", 9),
    channel("dm", "dm", 3),
    channel("gone", "solo", 10, true),
  ];
  it("keeps Solo chats, newest first, without archived ones", () => {
    expect(listMembers(channels, "solo").map((c) => c.id)).toEqual([
      "new-solo",
      "old-solo",
    ]);
  });
  it("keeps everything else for the other window", () => {
    expect(
      listMembers(channels, "rest")
        .map((c) => c.id)
        .sort(),
    ).toEqual(["dm", "team"]);
  });
});
