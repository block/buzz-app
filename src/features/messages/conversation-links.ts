import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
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
  position?: { start: { offset?: number }; end: { offset?: number } };
};

const skipped = new Set([
  "code",
  "inlineCode",
  "html",
  "definition",
  "image",
  "imageReference",
]);
// `MessageMarkdown` keeps encoded URL punctuation literal, so it ends a link.
const ENCODED = /&#(?:58|46|64|x3a|x2e|x40);/gi;

/** GFM renders only the first definition of each footnote, and only when
 * rendered text, or another rendered footnote, refers to it. */
function renderedFootnotes(tree: Node): ReadonlySet<Node> {
  const first = new Map<string, Node>();
  const define = (node: Node) => {
    const id = node.identifier?.toLowerCase();
    if (node.type === "footnoteDefinition" && id && !first.has(id))
      first.set(id, node);
    node.children?.forEach(define);
  };
  define(tree);
  const refs = (node: Node, out: string[]) => {
    if (node.type === "footnoteReference" && node.identifier)
      out.push(node.identifier.toLowerCase());
    for (const child of node.children ?? [])
      if (child.type !== "footnoteDefinition") refs(child, out);
    return out;
  };
  const rendered = new Set<Node>();
  const pending = refs(tree, []);
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    const definition = first.get(id);
    if (!definition || rendered.has(definition)) continue;
    rendered.add(definition);
    pending.push(...refs(definition, []));
  }
  return rendered;
}

/** The conversations a message body links to, in order, once each: the
 * channel of every `buzz://message` or `buzz://channel` link that
 * `MessageMarkdown` renders (bare, labeled, `<url>`, reference and footnote
 * links), not URLs in code, images, link labels or unused definitions. */
export function conversationLinks(content: string): readonly string[] {
  if (!/buzz:|buzz&#|&#98;/i.test(content)) return [];
  const prepared = preparedMarkdown(content);
  if (prepared.kind === "plain") return [];
  const source = prepared.content;
  const scan = scanMarkdown(source);
  if (scan.tooDeep) return [];
  const tree = fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  }) as Node;
  const footnotes = renderedFootnotes(tree);
  const delimiters = prepared.spoilerDelimiters;
  const found: string[] = [];
  const add = (url: string | undefined) => {
    const target = url ? parseBuzzLink(url) : null;
    if (target?.format === "legacy" && !found.includes(target.channelId))
      found.push(target.channelId);
  };
  const span = (node: Node) =>
    [node.position?.start.offset, node.position?.end.offset] as const;
  // Prose as the renderer links it: spoiler delimiters are placeholders and
  // encoded URL punctuation is literal, so both end a link.
  const prose = (start: number, end: number) => {
    let text = source.slice(start, end).replace(ENCODED, " ");
    for (const at of delimiters)
      if (at >= start && at + 2 <= end)
        text = `${text.slice(0, at - start)}  ${text.slice(at - start + 2)}`;
    messageLinkParts(text, undefined, (_from, _to, url) => add(url));
  };
  const visit = (node: Node) => {
    if (skipped.has(node.type)) return;
    const [start, end] = span(node);
    if (node.type === "link") {
      // A bare autolink is linked again as prose (`remarkBareLinkEnd`).
      const bare =
        start !== undefined &&
        end !== undefined &&
        node.children?.[0]?.value === node.url &&
        source.slice(start, end) === node.url;
      if (bare) prose(start, end);
      else add(node.url);
      return;
    }
    if (node.type === "linkReference") {
      add(scan.definitions.get(node.identifier?.toLowerCase() ?? ""));
      return;
    }
    if (node.type === "footnoteDefinition" && !footnotes.has(node)) return;
    if (node.type === "text") {
      const value = node.value ?? "";
      // Read from source when a spoiler delimiter falls inside this text, or
      // when the parser decoded something the renderer keeps literal.
      if (
        start !== undefined &&
        end !== undefined &&
        (delimiters.some((at) => at >= start && at + 2 <= end) ||
          (source.slice(start, end) !== value &&
            /&#|\\/.test(source.slice(start, end))))
      )
        prose(start, end);
      else messageLinkParts(value, undefined, (_f, _t, url) => add(url));
      return;
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  return Object.freeze(found);
}
