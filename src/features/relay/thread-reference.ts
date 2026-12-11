import {
  MAX_MARKDOWN_LENGTH,
  scanMarkdown,
  visibleHtmlSource,
} from "./message-content";

/** Message kinds that may appear as a thread root or reply. */
export const isThreadContent = (event: { kind: number }) =>
  [9, 40002, 40008].includes(event.kind);

/** Remove hidden markup using positions in the authored Markdown. */
function excerptSource(content: string): string | undefined {
  if (content.length > MAX_MARKDOWN_LENGTH) return undefined;
  const { tree, tooDeep } = scanMarkdown(content);
  if (tooDeep) return undefined;
  // Single pipes are stripped with the other formatting below. Protect them
  // first so removing markup cannot join them into a spoiler delimiter. Keep
  // the source length unchanged so the parsed offsets still apply.
  const source = content.replace(/\|\||\|/g, (pipes) =>
    pipes === "|" ? "_" : pipes,
  );
  const pieces: string[] = [];
  let offset = 0;
  const replace = (start: number, end: number, visible: string) => {
    pieces.push(source.slice(offset, start), visible);
    offset = end;
  };
  const visit = (node: typeof tree) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      switch (node.type) {
        case "definition":
        case "image":
        case "imageReference":
          replace(start, end, " ");
          return;
        case "html":
          replace(start, end, visibleHtmlSource(source.slice(start, end)));
          return;
        case "link":
        case "linkReference": {
          const labelStart = node.children?.[0]?.position?.start.offset;
          const labelEnd = node.children?.at(-1)?.position?.end.offset;
          if (labelStart === undefined || labelEnd === undefined) {
            replace(start, end, "");
          } else {
            replace(start, labelStart, "");
            node.children?.forEach(visit);
            replace(labelEnd, end, "");
          }
          return;
        }
      }
    }
    node.children?.forEach(visit);
  };
  visit(tree);
  pieces.push(source.slice(offset));
  return pieces.join("");
}

/** A short label for the thread source link, derived from its reconciled body. */
export function threadExcerpt(content: string): string | undefined {
  const source = excerptSource(content);
  if (!source) return undefined;
  const excerpt = Array.from(
    source
      .replace(/\|\|[\s\S]*?(?:\|\||$)/g, " ")
      .replace(/(?:https?:\/\/|buzz:\/\/)\S+/g, " ")
      .replace(/[`*_~>#|]/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
  if (!excerpt.length) return undefined;
  return excerpt.length > 64
    ? `${excerpt.slice(0, 63).join("")}…`
    : excerpt.join("");
}

/** NIP-10 matches relay ingest: last valid marked root/reply wins; a lone root is not a reply. */
export function threadReference(event: {
  readonly tags: readonly (readonly string[])[];
}) {
  if (references.has(event.tags)) return references.get(event.tags);
  const found = readReference(event.tags);
  references.set(event.tags, found);
  return found;
}

const references = new WeakMap<
  readonly (readonly string[])[],
  { rootId: string; parentId: string } | undefined
>();

function readReference(tags: readonly (readonly string[])[]) {
  let root: string | undefined;
  let reply: string | undefined;
  for (const [name, value, , marker] of tags) {
    if (name !== "e" || !value || !/^[0-9a-f]{64}$/i.test(value)) continue;
    if (marker === "root") root = value.toLowerCase();
    if (marker === "reply") reply = value.toLowerCase();
  }
  return reply ? { rootId: root ?? reply, parentId: reply } : undefined;
}
