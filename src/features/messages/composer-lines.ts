import {
  EditorState,
  AllSelection,
  Selection,
  TextSelection,
  type Transaction,
  type Command,
} from "prosemirror-state";
import {
  joinBackward,
  joinForward,
  joinTextblockBackward,
  joinTextblockForward,
  lift,
} from "prosemirror-commands";
import { liftListItem } from "prosemirror-schema-list";
import type { Node as EditorNode, ResolvedPos } from "prosemirror-model";
import type { EditorView } from "prosemirror-view";
import {
  composerSchema as schema,
  projectComposerDocument,
} from "./composer-document";

/** The selection a block toggle formats. One ending at the very start of a
 * line with text selects none of it, so it ends with the line before, or just
 * past a table there, which holds no caret. */
export function blockSelection(doc: EditorNode, current: Selection): Selection {
  // Select all is the text from the first caret to the last, as a toggle uses.
  const selection =
    current instanceof AllSelection
      ? TextSelection.between(
          Selection.atStart(doc).$from,
          Selection.atEnd(doc).$to,
        )
      : current;
  if (selection.empty) return selection;
  const source = projectComposerDocument(doc);
  const start = source.source(selection.from),
    end = source.source(selection.to);
  const text = source.draft.text;
  // An empty line holds no text to leave out, so reaching it selects it whole.
  const empty = end === text.length || text[end] === "\n";
  if (end <= start || text[end - 1] !== "\n" || empty) return selection;
  const table = source.tables.find((table) => table.end === end - 1);
  const to = table
    ? table.to
    : Math.max(selection.from, source.position(end - 1, -1));
  const backward = selection.anchor > selection.head;
  return TextSelection.create(
    doc,
    backward ? to : selection.from,
    backward ? selection.from : to,
  );
}

// Only authored breaks are editable. The source of an inline atom can
// contain newlines that are not positions in the editor.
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

function lineAt($pos: ResolvedPos) {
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

/** Keep the original selection, which can be on the other side of the
 * boundary when Delete joins the first line of the following block. */
export function isolateLines(
  tr: Transaction,
  range: { from: number; to: number } = tr.selection,
) {
  const $from = tr.doc.resolve(range.from);
  const $to = tr.doc.resolve(range.to);
  const first = lineAt($from);
  const last = range.from === range.to ? first : lineAt($to);
  let { anchor, head } = tr.selection;
  const split = (pos: number, bias: number) => {
    const steps = tr.steps.length;
    splitAtBreak(tr, pos);
    const mapping = tr.mapping.slice(steps);
    anchor = mapping.map(anchor, bias);
    head = mapping.map(head, bias);
  };
  // Split right to left so the earlier break keeps its original position.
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

/** Use native ProseMirror block commands, composing their steps into the same
 * transaction as token expansion/selection isolation. No second history owner. */
export function apply(tr: Transaction, command: Command) {
  const state = EditorState.create({
    doc: tr.doc,
    selection: tr.selection,
    storedMarks: tr.storedMarks,
  });
  return command(state, (next) => {
    for (const step of next.steps) tr.step(step);
    tr.setSelection(next.selection.getBookmark().resolve(tr.doc));
    if (next.storedMarksSet) tr.setStoredMarks(next.storedMarks);
  });
}

function atTextblockEdge(
  state: EditorState,
  forward: boolean,
  view?: EditorView,
): ResolvedPos | null {
  const { $from, empty } = state.selection;
  if (!empty) return null;
  const atEdge = view
    ? view.endOfTextblock(forward ? "forward" : "backward", state)
    : forward
      ? $from.parentOffset === $from.parent.content.size
      : $from.parentOffset === 0;
  return atEdge ? $from : null;
}

function findCut($pos: ResolvedPos, forward: boolean): ResolvedPos | null {
  if ($pos.parent.type.spec.isolating) return null;
  for (let i = $pos.depth - 1; i >= 0; i--) {
    const parent = $pos.node(i);
    const hasSibling = forward
      ? $pos.index(i) + 1 < parent.childCount
      : $pos.index(i) > 0;
    if (hasSibling) {
      return $pos.doc.resolve(forward ? $pos.after(i + 1) : $pos.before(i + 1));
    }
    if (parent.type.spec.isolating) break;
  }
  return null;
}

// Follow the same first-child path as ProseMirror's joinTextblockForward
// and joinTextblockBackward. A nearby cursor could skip an isolating node.
function firstTextPosition($cut: ResolvedPos) {
  let node = $cut.nodeAfter;
  let pos = $cut.pos + 1;
  while (node && !node.isTextblock) {
    if (node.type.spec.isolating) return;
    node = node.firstChild;
    pos++;
  }
  return node ? pos : undefined;
}

function isListType(type: ResolvedPos["parent"]["type"]): boolean {
  return (
    type === schema.nodes.bullet_list || type === schema.nodes.ordered_list
  );
}

function joinListsAt(tr: Transaction, pos: number): void {
  const $join = tr.doc.resolve(pos);
  const before = $join.nodeBefore;
  const after = $join.nodeAfter;
  if (
    before &&
    after &&
    before.type === after.type &&
    isListType(before.type) &&
    before.canReplace(before.childCount, before.childCount, after.content) &&
    $join.parent.canReplace($join.index(), $join.index() + 1)
  ) {
    tr.join($join.pos);
  }
}

function joinAdjacentLists(tr: Transaction, listDepth: number): void {
  const { $from } = tr.selection;
  if ($from.depth < listDepth) return;
  joinListsAt(tr, $from.after(listDepth));
}

/** Delete on a blank line directly above a list or quote removes the line, as
 * Backspace on it does, instead of pulling the first item out of its wrapper. */
function deleteBlankLineBefore(
  state: EditorState,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const line = lineAt(state.selection.$from);
  if (line && line.from !== line.to) return false;
  const tr = state.tr;
  isolateLines(tr);
  const { $from } = tr.selection;
  const parent = $from.node(-1);
  const index = $from.index(-1);
  if (
    $from.parent.content.size ||
    $from.depth < 1 ||
    !parent.canReplace(index, index + 1)
  )
    return false;
  if (dispatch) {
    const from = $from.before();
    tr.delete(from, $from.after());
    tr.setSelection(Selection.near(tr.doc.resolve(from)));
    joinListsAt(tr, from);
    dispatch(tr.scrollIntoView());
  }
  return true;
}

function joinAcrossBoundary(
  state: EditorState,
  forward: boolean,
  dispatch?: (tr: Transaction) => void,
  view?: EditorView,
): boolean {
  const $from = atTextblockEdge(state, forward, view);
  if (!$from) return false;
  const $cut = findCut($from, forward);
  if (!$cut) return false;
  const before = $cut.nodeBefore;
  const after = $cut.nodeAfter;
  const direct = before?.isTextblock && after?.isTextblock;
  const join = forward ? joinForward : joinBackward;
  // Joining like paragraphs leaves later lines in the same context. Splitting
  // them here would unnecessarily sever marks that span a newline.
  if (direct && before.type === after.type) return join(state, dispatch, view);
  if (
    !direct &&
    forward &&
    $cut.pos === $from.after() &&
    deleteBlankLineBefore(state, dispatch)
  )
    return true;
  const tr = state.tr;
  const start = firstTextPosition($cut);
  if (start === undefined) return false;
  isolateLines(tr, { from: start, to: start });
  if (direct && !tr.docChanged) return join(state, dispatch, view);
  const command = direct
    ? join
    : forward
      ? joinTextblockForward
      : joinTextblockBackward;
  if (!apply(tr, command)) return false;
  if (!direct) joinAdjacentLists(tr, $cut.depth + 1);
  dispatch?.(tr.scrollIntoView());
  return true;
}

const liftBlockAtStart: Command = (state, dispatch, view) => {
  const $from = atTextblockEdge(state, false, view);
  if (!$from || $from.depth < 2) return false;
  const parent = $from.node(-1);
  const index = $from.index(-1);
  if (parent.type === schema.nodes.list_item)
    return index === 0 && liftListItem(schema.nodes.list_item)(state, dispatch);
  // A quote's first line leaves the quote. So does a new empty last line, as
  // in other chat apps, rather than being deleted with the caret moving up.
  // Other lines join the line above, so Backspace never toggles them.
  if (
    parent.type === schema.nodes.blockquote &&
    (index === 0 ||
      (index === parent.childCount - 1 && !$from.parent.content.size))
  )
    return lift(state, dispatch);
  return false;
};

export const composerJoinBackward: Command = (state, dispatch, view) =>
  liftBlockAtStart(state, dispatch, view) ||
  joinAcrossBoundary(state, false, dispatch, view);

export const composerJoinForward: Command = (state, dispatch, view) =>
  joinAcrossBoundary(state, true, dispatch, view);
