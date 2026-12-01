import { scanMarkdown } from "../relay/message-content";
import { parseBuzzLink } from "../navigation/buzz-links";
import { preparedMarkdown } from "./markdown-preparation";
import { messageLinkParts } from "./message-link-parts";

type Node = {
  type: string;
  url?: string;
  identifier?: string;
  value?: string;
  children?: Node[] | undefined;
};

const skipped = new Set([
  "code",
  "inlineCode",
  "html",
  "definition",
  "image",
  "imageReference",
]);

/** The conversations a message body links to, in order, once each: the
 * channel of every `buzz://message` or `buzz://channel` link its prose renders
 * (bare, labeled, `<url>` and reference links), not links in code or images. */
export function conversationLinks(content: string): readonly string[] {
  if (!/buzz:/i.test(content)) return [];
  let made: ReturnType<typeof scanMarkdown> | undefined;
  const prepared = preparedMarkdown(content, (scan) => {
    made = scan;
  });
  if (prepared.kind === "plain") return [];
  const scan = made ?? scanMarkdown(prepared.content);
  if (scan.tooDeep) return [];
  const found: string[] = [];
  const add = (url: string | undefined) => {
    const target = url ? parseBuzzLink(url) : null;
    if (target?.format === "legacy" && !found.includes(target.channelId))
      found.push(target.channelId);
  };
  const visit = (node: Node) => {
    if (skipped.has(node.type)) return;
    if (node.type === "link" || node.type === "linkReference") {
      add(
        node.type === "link"
          ? node.url
          : scan.definitions.get(node.identifier?.toLowerCase() ?? ""),
      );
      return;
    }
    if (node.type === "text") {
      if (node.value)
        messageLinkParts(node.value, undefined, (_from, _to, url) => add(url));
      return;
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(scan.tree as Node);
  return Object.freeze(found);
}
