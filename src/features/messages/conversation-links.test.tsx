import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseBuzzLink } from "../navigation/buzz-links";
import { conversationLinks } from "./conversation-links";
import { linkCases } from "./conversation-links.fixtures";
import { MessageMarkdown } from "./MessageMarkdown";

/** The conversations `MessageMarkdown` actually links, in order, once each. */
function rendered(content: string) {
  const html = renderToStaticMarkup(
    <MessageMarkdown
      row={{
        id: "message",
        channelId: "channel",
        authorId: "author",
        content,
        createdAt: 1,
        mentions: [],
        participants: [],
        attachments: [],
        reactions: [],
        replyCount: 0,
        emoji: [],
      }}
      media={() => undefined}
      onOpenLink={() => false}
      canOpenLink={(target) => !!parseBuzzLink(target)}
      participantProfiles={new Map()}
    />,
  );
  const ids: string[] = [];
  for (const [, href] of html.matchAll(/href="([^"]*)"/g)) {
    const target = parseBuzzLink(
      (href ?? "").replaceAll("&amp;", "&").replaceAll("&quot;", '"'),
    );
    if (target?.format === "legacy" && !ids.includes(target.channelId))
      ids.push(target.channelId);
  }
  return ids;
}

describe("conversationLinks", () => {
  it.each(linkCases)(
    "never names a conversation Buzz doesn't link: %j",
    (content) => {
      const linked = rendered(content);
      for (const id of conversationLinks(content)) expect(linked).toContain(id);
    },
  );

  it.each([
    "see buzz://channel/p",
    "<buzz://channel/p>",
    "[notes](buzz://channel/p)",
    "**buzz://channel/p**",
    "~~buzz://channel/p~~",
    "||buzz://channel/p||",
    "||a &amp; buzz://channel/p||",
    "See [the notes][n].\n\n[n]: buzz://channel/p",
    "hi[^a]\n\n[^a]: see[^b]\n[^b]: buzz://channel/p",
  ])("finds what Buzz links in ordinary text: %j", (content) => {
    expect(rendered(content)).toEqual(["p"]);
    expect(conversationLinks(content)).toEqual(["p"]);
  });

  it.each([
    "`buzz://channel/p`",
    "[label buzz://channel/p](https://example.com)",
    "https://example.com/?next=buzz://channel/p",
    "www.example.com/buzz://channel/p",
    "hi\n\n[^unused]: see [x](buzz://channel/p)",
    "buzz: example buzz&#58;//channel/p",
    "buzz://channel/p\\|\\|",
  ])("ignores what Buzz shows as text: %j", (content) => {
    expect(rendered(content)).toEqual([]);
    expect(conversationLinks(content)).toEqual([]);
  });
});
