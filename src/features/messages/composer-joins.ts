import {
  Selection,
  type EditorState,
  type Transaction,
  type Command,
} from "prosemirror-state";
import {
  chainCommands,
  joinBackward,
  joinForward,
  joinTextblockBackward,
  joinTextblockForward,
  lift,
} from "prosemirror-commands";
import { liftListItem } from "prosemirror-schema-list";
import type { ResolvedPos } from "prosemirror-model";
import type { EditorView } from "prosemirror-view";
import { apply } from "./composer-blocks";
import { composerSchema as schema } from "./composer-document";
import { isolateLines, lineAt } from "./composer-lines";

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

// ProseMirror follows the first child down to the text it will join. Looking
// for the nearest cursor position could skip over an isolating node.
function firstTextPosition($cut: ResolvedPos) {
  let node = $cut.nodeAfter;
  let pos = $cut.pos + 1;
  while (node && !node.isTextblock) {
    if (node.type.spec.isolating) return;
    node = node.firstChild;
    pos++;
  }
  return node ? $cut.doc.resolve(pos) : undefined;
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

// Pressing Delete on a blank line above a list or quote should remove the
// blank line and leave the list or quote intact.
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

function joinAcrossBoundary(direction: "forward" | "backward"): Command {
  const forward = direction === "forward";
  const joinBlocks = forward ? joinForward : joinBackward;
  const joinText = forward ? joinTextblockForward : joinTextblockBackward;

  return (state, dispatch, view) => {
    const $from = atTextblockEdge(state, forward, view);
    if (!$from) return false;
    const $cut = findCut($from, forward);
    if (!$cut) return false;

    const before = $cut.nodeBefore;
    const after = $cut.nodeAfter;
    const tr = state.tr;
    if (before?.isTextblock && after?.isTextblock) {
      // Splitting here could break formatting that spans multiple lines.
      if (before.type !== after.type)
        isolateLines(tr, tr.doc.resolve($cut.pos + 1));
      if (!tr.docChanged) return joinBlocks(state, dispatch, view);
      if (!apply(tr, joinBlocks)) return false;
    } else {
      if (
        forward &&
        $cut.pos === $from.after() &&
        deleteBlankLineBefore(state, dispatch)
      )
        return true;

      const $start = firstTextPosition($cut);
      if (!$start) return false;
      isolateLines(tr, $start);
      if (!apply(tr, joinText)) return false;
      joinAdjacentLists(tr, $cut.depth + 1);
    }
    dispatch?.(tr.scrollIntoView());
    return true;
  };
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

export const composerJoinBackward = chainCommands(
  liftBlockAtStart,
  joinAcrossBoundary("backward"),
);

export const composerJoinForward = joinAcrossBoundary("forward");
