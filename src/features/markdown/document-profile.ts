import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import { parseBuzzLink } from "../navigation/buzz-links";
import { MAX_MARKDOWN_LENGTH, safeLinkUrl } from "../relay/message-content";
import type { MarkdownProfile } from "./profiles";
import { ARTIFACT_RELAY_CONTENT_BYTES } from "../relay/artifact-event-limits";
import { guardDocument } from "./guard";

const COMMENT = /<!--[\s\S]*?-->/g;

/** Drops `<!-- comments -->`, which Markdown leaves unseen; other raw HTML still shows as text. */
function remarkDropComments() {
  const drop = (node: Nodes) => {
    if (!("children" in node)) return;
    node.children = node.children.filter((child) => {
      if (child.type !== "html") return true;
      child.value = child.value.replace(COMMENT, "");
      return child.value.trim() !== "";
    }) as typeof node.children;
    node.children.forEach(drop);
  };
  return drop;
}

/** Canvas and Notes: GFM, raw HTML shown as text except comments, and only Buzz or safe links. */
export const DOCUMENT_PROFILE: MarkdownProfile = {
  syntax: [remarkGfm],
  transforms: [remarkDropComments],
  html: "literal",
  urlTransform: (url) =>
    parseBuzzLink(url) ? url : (safeLinkUrl(url) ?? null),
};

/** GFM pads every table row to its header's width, so a small sparse table
 * can still expand to many cells. */
export const DOCUMENT_RENDER_CELLS = 10_000;

// A single document can use the full size of a saved Docs body.
export const DOCUMENT_MARKDOWN_LENGTH = ARTIFACT_RELAY_CONTENT_BYTES;

// Leave room to trim unsaved edits above the Docs save limit.
export const DOCUMENT_DRAFT_LENGTH = 2 * DOCUMENT_MARKDOWN_LENGTH;

/** Shared bounds for viewing document Markdown and rendering its editor grids.
 * A screen with its own profile passes it, so the guard parses its syntax. */
export function fitsDocumentRenderBudget(
  markdown: string,
  profile: MarkdownProfile = DOCUMENT_PROFILE,
  maxLength = MAX_MARKDOWN_LENGTH,
) {
  return guardDocument(markdown, profile, {
    chars: Math.min(maxLength, DOCUMENT_MARKDOWN_LENGTH),
    cells: DOCUMENT_RENDER_CELLS,
  });
}
