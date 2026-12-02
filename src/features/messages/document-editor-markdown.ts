import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmStrikethrough } from "micromark-extension-gfm-strikethrough";
import { gfmStrikethroughFromMarkdown } from "mdast-util-gfm-strikethrough";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import type { Mark, Node as EditorNode } from "prosemirror-model";
import { decode } from "nostr-tools/nip19";
import type { RootContent } from "mdast";
import {
  composerSchema as schema,
  projectComposerDocument,
} from "./composer-document";
import { composerLinkUrl } from "./composer-link";
import {
  mentionBoundary,
  mentionDraft,
  type MentionDraft,
  type MentionRecipient,
} from "./mention-draft";
import { composerMarkdown } from "./composer-markdown";
import { MAX_MARKDOWN_LENGTH, scanMarkdown } from "../relay/message-content";
import { fitsDocumentRenderBudget } from "../markdown/document-profile";

/** Use the existing editor schema; unsupported syntax remains editable source.
 * Chat drafts keep each line break and have no headings or tables, so those
 * stay source there. `recipients` are the only people a prose `@Name`, or a
 * `[@Name](nostr:npub…)` link, becomes a mention of; every other name stays
 * text, so an import can never mention anyone new. */
export function documentEditorDraft(
  markdown: string,
  {
    mode = "document",
    recipients = [],
  }: {
    mode?: "chat" | "document";
    recipients?: readonly MentionRecipient[];
  } = {},
) {
  const chat = mode === "chat";
  if (markdown.length > MAX_MARKDOWN_LENGTH) return mentionDraft(markdown);
  const scan = scanMarkdown(markdown);
  const { tooDeep } = scan;
  if (tooDeep) return mentionDraft(markdown);
  const tree = fromMarkdown(markdown, {
    extensions: [gfmStrikethrough(), gfmTable()],
    mdastExtensions: [gfmStrikethroughFromMarkdown(), gfmTableFromMarkdown()],
  });
  const raw = (node: RootContent) =>
    markdown.slice(
      node.position?.start.offset ?? 0,
      node.position?.end.offset ?? 0,
    );
  const text = (value: string, marks: readonly Mark[] = []) =>
    value ? [schema.text(value, marks)] : [];
  // Longer names first, so `@Sam Westerman` is not read as `@Sam`.
  const names = [...recipients].sort((a, b) => b.name.length - a.name.length);
  let mentioned = 0;
  const mention = (who: MentionRecipient, marks: readonly Mark[]) => {
    mentioned++;
    return schema.nodes.token.create(
      { source: `@${who.name}`, recipient: who },
      null,
      marks.filter((mark) => mark.type !== schema.marks.literal),
    );
  };
  /** Prose with each recipient's `@Name` as their mention, up to the 32 a
   * draft holds. A name inside a word or a URL path stays text, and so does
   * an escaped `\@Name`: `escaped` holds the indices of escaped characters. */
  const prose = (
    value: string,
    marks: readonly Mark[],
    escaped?: ReadonlySet<number>,
    offset = 0,
  ) => {
    const nodes: EditorNode[] = [];
    let from = 0;
    for (let at = value.indexOf("@"); at >= 0; at = value.indexOf("@", at)) {
      const who =
        mentioned < 32 &&
        !escaped?.has(offset + at) &&
        (!at || /[\s([{"'“‘]/u.test(value[at - 1] ?? ""))
          ? names.find(
              ({ name }) =>
                value.startsWith(name, at + 1) &&
                mentionBoundary(value, at + 1 + name.length),
            )
          : undefined;
      if (!who) {
        at++;
        continue;
      }
      nodes.push(...text(value.slice(from, at), marks), mention(who, marks));
      at = from = at + 1 + who.name.length;
    }
    return [...nodes, ...text(value.slice(from), marks)];
  };
  /** The indices in a text node's value that its source escaped with a
   * backslash. An entity is skipped up to the next character that matches. */
  const escapes = (source: string, value: string) => {
    const found = new Set<number>();
    for (let i = 0, j = 0; j < value.length && i >= 0; j++) {
      if (source[i] === "\\" && source[i + 1] === value[j]) {
        found.add(j);
        i += 2;
      } else if (source[i] === value[j]) i++;
      else {
        i = source.indexOf(value[j] ?? "", i);
        if (i >= 0) i++;
      }
    }
    return found;
  };
  const npub = (url: string) => {
    if (!url.startsWith("nostr:npub1")) return;
    try {
      const decoded = decode(url.slice(6));
      return decoded.type === "npub" ? decoded.data : undefined;
    } catch {
      return;
    }
  };
  // Link labels serialize as escaped text. Keep the whole source link when a
  // label needs syntax that the link mark cannot represent (code or images).
  const linkLabel = (node: RootContent): boolean =>
    node.type === "text" ||
    node.type === "break" ||
    ((node.type === "strong" ||
      node.type === "emphasis" ||
      node.type === "delete") &&
      node.children.every(linkLabel));
  const inline = (
    node: RootContent,
    marks: readonly Mark[] = [],
  ): EditorNode[] => {
    if (node.type === "text") {
      const source = raw(node);
      const literal = source !== node.value;
      const kept = literal ? [...marks, schema.marks.literal.create()] : marks;
      if (marks.some((mark) => mark.type === schema.marks.link))
        return text(node.value.replace(/\n/g, " "), kept);
      const escaped = literal ? escapes(source, node.value) : undefined;
      if (!chat) return prose(node.value.replace(/\n/g, " "), kept, escaped);
      let offset = 0;
      return node.value.split("\n").flatMap((line, index) => {
        const at = offset;
        offset += line.length + 1;
        return [
          ...(index ? [schema.nodes.hard_break.create(null, null, marks)] : []),
          ...prose(line, kept, escaped, at),
        ];
      });
    }
    if (node.type === "inlineCode")
      return marks.length
        ? text(raw(node), marks)
        : text(node.value, [schema.marks.code.create()]);
    if (node.type === "break")
      return [schema.nodes.hard_break.create(null, null, marks)];
    const mark =
      node.type === "strong"
        ? schema.marks.bold
        : node.type === "emphasis"
          ? schema.marks.italic
          : node.type === "delete"
            ? schema.marks.strike
            : undefined;
    if (mark && "children" in node)
      return node.children.flatMap((child) =>
        inline(child, mark.create().addToSet(marks)),
      );
    if (node.type === "link" && mentioned < 32) {
      const pubkey = npub(node.url);
      const label = node.children.length === 1 ? node.children[0] : undefined;
      const who = names.find(
        (item) =>
          item.pubkey === pubkey &&
          label?.type === "text" &&
          label.value === `@${item.name}`,
      );
      if (who) return [mention(who, marks)];
    }
    if (
      node.type === "link" &&
      composerLinkUrl(node.url) &&
      node.title == null &&
      node.children.length > 0 &&
      node.children.every(linkLabel)
    )
      return node.children.flatMap((child) =>
        inline(child, [...marks, schema.marks.link.create({ href: node.url })]),
      );
    return text(raw(node), marks);
  };
  // A descendant's source slice still includes continuation-line quote/list
  // prefixes. Fall back at the root container so serialization cannot add them
  // a second time. Fully supported containers keep their rich structure.
  // Only a check: the mentions its inline pass reads aren't kept.
  const supportedBlock = (node: RootContent): boolean => {
    const kept = mentioned;
    try {
      return supports(node);
    } finally {
      mentioned = kept;
    }
  };
  const supports = (node: RootContent): boolean =>
    ((node.type === "paragraph" || (node.type === "heading" && !chat)) &&
      node.children
        .flatMap((child) => inline(child))
        .every(
          (child) => !child.isText || !child.textContent.includes("\n"),
        )) ||
    (node.type === "code" && node.meta == null) ||
    (node.type === "blockquote" && node.children.every(supportedBlock)) ||
    (node.type === "list" &&
      node.children.every(
        (item) =>
          item.checked == null &&
          (item.children.length === 0 ||
            item.children[0]?.type === "paragraph") &&
          item.children.every(supportedBlock),
      ) &&
      !/^\s*[-*+]\s+\[[ xX]\]/m.test(raw(node)));
  // Chat paragraphs are lines, so a blank line between two of them is an
  // empty paragraph; other blocks are already separated by one.
  const blocks = (
    nodes: readonly RootContent[],
    map: (node: RootContent) => EditorNode,
  ) => {
    const { paragraph } = schema.nodes;
    const mapped = nodes.map(map);
    if (!chat) return mapped;
    return mapped.flatMap((node, index) => {
      if (!index) return [node];
      const before = nodes[index - 1]?.position?.end.offset;
      const after = nodes[index]?.position?.start.offset;
      const blank = markdown.slice(before, after).split("\n").length - 2;
      return node.type === paragraph && mapped[index - 1]?.type === paragraph
        ? [...Array.from({ length: blank }, () => paragraph.create()), node]
        : [node];
    });
  };
  const block = (node: RootContent): EditorNode => {
    if (node.type === "heading")
      return schema.nodes.heading.create(
        { level: node.depth },
        node.children.flatMap((child) => inline(child)),
      );
    if (node.type === "paragraph")
      return schema.nodes.paragraph.create(
        null,
        node.children.flatMap((child) => inline(child)),
      );
    if (node.type === "code")
      return schema.nodes.code_block.create(
        { language: node.lang ?? null },
        text(node.value),
      );
    if (node.type === "blockquote")
      return schema.nodes.blockquote.create(
        null,
        node.children.length
          ? blocks(node.children, block)
          : schema.nodes.paragraph.create(),
      );
    if (node.type === "list")
      return schema.nodes[node.ordered ? "ordered_list" : "bullet_list"].create(
        {
          ...(node.ordered ? { order: node.start ?? 1 } : {}),
          spread: node.spread,
        },
        node.children.map((item) =>
          schema.nodes.list_item.create(
            { spread: item.spread },
            item.children.length
              ? blocks(item.children, block)
              : schema.nodes.paragraph.create(),
          ),
        ),
      );
    return schema.nodes.paragraph.create(null, text(raw(node)));
  };
  const withinTableBudget =
    !tree.children.some((node) => node.type === "table") ||
    fitsDocumentRenderBudget(markdown);
  const root = blocks(tree.children, (node) => {
    if (supportedBlock(node)) return block(node);
    const source = raw(node);
    if (node.type === "table" && !chat && withinTableBudget) {
      const columns = node.children[0]?.children.length ?? 0;
      // GFM pads short rows and hides extra cells. Keep excessive expansion
      // and any cells the grid would hide visible in the source fallback.
      if (
        columns * node.children.length <= source.length &&
        node.children.every((row) => row.children.length <= columns)
      )
        return schema.nodes.markdown_table.create({ source });
    }
    // A chat draft keeps headings and tables as their source, with the
    // mentions in it.
    return schema.nodes.paragraph.create(
      null,
      chat && (node.type === "heading" || node.type === "table")
        ? prose(source, [])
        : text(source),
    );
  });
  const doc = schema.nodes.doc.create(
    null,
    root.length ? root : schema.nodes.paragraph.create(),
  );
  doc.check();
  return projectComposerDocument(doc).draft;
}

/** CommonMark document structure; bounded-parser fallbacks stay exact source. */
export function documentEditorMarkdown(draft: MentionDraft) {
  return composerMarkdown(draft, {
    mode: draft.document ? "document" : "chat",
  });
}
