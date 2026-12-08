// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { writeView } from "../../shared/view-state";
import { linkedDraftKey, readLinkedChat } from "./linked-chat";

afterEach(() => localStorage.clear());
const origin = "https://relay.example.org";
const scope = `${origin}:${"a".repeat(64)}`;
const channel = "6cb713cf-6be0-4fd6-a476-c4e033185959";
const docLink = (community: string, plugin = "buzz.docs") =>
  `buzz://plugin?id=${plugin}&page=docs&route.view=doc&route.community=${encodeURIComponent(community)}&route.channel=${channel}&route.id=2e10ac87-5af8-4010-9a64-664b7e98337e`;
const readBack = (link: string, channelId = channel) => {
  writeView(scope, linkedDraftKey("probe"), { channelId, link });
  return readLinkedChat(scope, linkedDraftKey("probe"))?.link;
};

it("reads back a Docs link from this community, addressed by its storage channel", () => {
  expect(readBack(docLink(origin))).toBe(docLink(origin));
  expect(readBack(`buzz://channel/${channel}`)).toBe(
    `buzz://channel/${channel}`,
  );
});

it("refuses Docs links from another community, other plugins and other channels", () => {
  expect(readBack(docLink("https://other.example.org"))).toBeUndefined();
  expect(readBack(docLink(origin, "example.other"))).toBeUndefined();
  expect(readBack(docLink(origin), "another-channel")).toBeUndefined();
});
