/**
 * In chat, Shift+Enter starts a new line in the same paragraph. ProseMirror
 * edits whole paragraphs, so pressing Delete at the end of a list can pull
 * every line of the next paragraph into the last list item.
 *
 * These helpers split the paragraph so only the first line joins the list.
 * Formatting uses the same approach to change just the selected lines.
 * The split is part of the edit, so one undo restores both the text and
 * the selection.
 */

import { TextSelection, type Transaction } from "prosemirror-state";
import type { Node as EditorNode, ResolvedPos } from "prosemirror-model";
import { composerSchema as schema } from "./composer-document";

// An inline token can contain newlines in its source, but the editor treats
// the whole token as one unit.
function* lineBreaks(paragraph: EditorNode, start: number) {
  let pos = start;
  for (let i = 0; i < paragraph.childCount; i++) {
    const child = paragraph.child(i);
    if (child.type === schema.nodes.hard_break) yield pos;
    else if (child.isText) {
      const text = child.textContent;
      for (let j = text.indexOf("\n"); j >= 0; j = text.indexOf("\n", j + 1))
        yield pos + j;
    }
    pos += child.nodeSize;
  }
}

export function lineAt($pos: ResolvedPos) {
  if ($pos.parent.type !== schema.nodes.paragraph) return;
  let from = $pos.start();
  let to = $pos.end();
  for (const pos of lineBreaks($pos.parent, from)) {
    if (pos >= $pos.pos) {
      to = pos;
      break;
    }
    from = pos + 1;
  }
  return { from, to };
}

function splitAtBreak(tr: Transaction, pos: number) {
  tr.delete(pos, pos + 1).split(pos);
}

// When you press Delete at the end of a list, the cursor stays in the list
// while we split the paragraph that follows it.
export function isolateLines(tr: Transaction, $caret?: ResolvedPos) {
  const $from = $caret ?? tr.selection.$from;
  const $to = $caret ?? tr.selection.$to;
  const first = lineAt($from);
  const last = $from.pos === $to.pos ? first : lineAt($to);
  let { anchor, head } = tr.selection;
  const split = (pos: number, bias: number) => {
    const steps = tr.steps.length;
    splitAtBreak(tr, pos);
    const mapping = tr.mapping.slice(steps);
    anchor = mapping.map(anchor, bias);
    head = mapping.map(head, bias);
  };
  // Splitting from right to left keeps the earlier break in place.
  if (last && last.to < $to.end()) split(last.to, -1);
  if (first && first.from > $from.start()) split(first.from - 1, 1);
  tr.setSelection(TextSelection.create(tr.doc, anchor, head));
}

export function splitSelectedLines(tr: Transaction) {
  const breaks: number[] = [];
  tr.doc.nodesBetween(tr.selection.from, tr.selection.to, (node, pos) => {
    if (node.type !== schema.nodes.paragraph) return;
    for (const point of lineBreaks(node, pos + 1)) breaks.push(point);
    return false;
  });
  for (const pos of breaks.reverse()) splitAtBreak(tr, pos);
}
