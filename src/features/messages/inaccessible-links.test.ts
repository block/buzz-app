import { describe, expect, it } from "vitest";
import type { ChannelSummary } from "../relay/contracts";
import { conversationLinks } from "./conversation-links";
import { inaccessibleLinks } from "./inaccessible-links";

const V = "f".repeat(64);
const A = "a".repeat(64);
const B = "b".repeat(64);
const id = "1".repeat(64);
const open = (channelId: string, members: string[]): ChannelSummary => ({
  id: channelId,
  name: channelId,
  visibility: "public",
  channelType: "stream",
  members,
});
const priv = (
  channelId: string,
  members: string[],
  extra: Partial<ChannelSummary> = {},
): ChannelSummary => ({
  id: channelId,
  name: channelId,
  visibility: "private",
  private: true,
  channelType: "stream",
  members,
  ...extra,
});

describe("conversationLinks", () => {
  it("finds the channels a message renders links to, once each, outside code", () => {
    const text = [
      `see buzz://message?channel=c1&id=${id}`,
      "<buzz://channel/c2> and [notes](buzz://channel/c1)",
      "`buzz://channel/c3`",
      "```\nbuzz://channel/c4\n```",
      "[label buzz://channel/c5](https://example.com)",
      "https://example.com/?next=buzz://channel/c6",
      "![x](buzz://channel/c7)",
    ].join("\n\n");
    expect(conversationLinks(text)).toEqual(["c1", "c2"]);
  });

  it("follows reference links and ignores bodies without buzz links", () => {
    expect(
      conversationLinks("See [the notes][n].\n\n[n]: buzz://channel/c1"),
    ).toEqual(["c1"]);
    expect(conversationLinks("nothing to see")).toEqual([]);
  });
});

describe("inaccessibleLinks", () => {
  const lookup = (channels: ChannelSummary[]) => (channelId: string) =>
    channels.find((channel) => channel.id === channelId);

  it("names the members here who aren't in the linked private channel, never the viewer", () => {
    const target = priv("there", [V, B]);
    expect(
      inaccessibleLinks(
        priv("here", [V, A, B]),
        ["there"],
        lookup([target]),
        V,
      ),
    ).toEqual([{ target, people: [A] }]);
  });

  it("says nothing for open targets, the same channel, unknown or unconfirmed rosters", () => {
    const here = priv("here", [V, A]);
    for (const target of [
      open("there", [V]),
      priv("there", []),
      priv("there", [V], { cached: true }),
      priv("there", [V], { metadataCached: true }),
      priv("there", [V], { metadataPending: true }),
    ])
      expect(inaccessibleLinks(here, ["there"], lookup([target]), V)).toEqual(
        [],
      );
    expect(
      inaccessibleLinks(here, ["here", "missing"], lookup([here]), V),
    ).toEqual([]);
  });

  it("says nothing from an open conversation, whose readers no roster names", () => {
    const here = open("here", [V, A]);
    expect(
      inaccessibleLinks(here, ["there"], lookup([priv("there", [V])]), V),
    ).toEqual([]);
  });

  it("reads a DM's participants when it carries no roster", () => {
    const dm: ChannelSummary = {
      id: "dm",
      name: "dm",
      hidden: true,
      channelType: "dm",
      participants: [A],
    };
    expect(
      inaccessibleLinks(dm, ["there"], lookup([priv("there", [V])]), V),
    ).toMatchObject([{ people: [A] }]);
  });
});
