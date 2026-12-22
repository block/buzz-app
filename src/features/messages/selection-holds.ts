// Read at the press: macOS selects the word under a secondary click before
// its contextmenu event.
export const selectionHolds = ({
  target,
  clientX: x,
  clientY: y,
}: MouseEvent) => {
  const selection = (target as Node).ownerDocument?.getSelection();
  if (!selection || selection.isCollapsed) return false;
  for (let index = 0; index < selection.rangeCount; index++)
    for (const box of selection.getRangeAt(index).getClientRects())
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
        return true;
  return false;
};
