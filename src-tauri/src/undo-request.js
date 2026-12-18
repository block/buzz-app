// The active view can claim the Edit menu action. Text editors and guest
// browsers keep the platform's normal responder-chain undo.
function _requestUndo() {
  if (browserSessionId !== null) return "unhandled";
  const target = document.activeElement;
  if (
    !target ||
    target.isContentEditable ||
    target.closest("input, textarea, select")
  ) {
    return "unhandled";
  }
  const handled = !target.dispatchEvent(
    new Event("buzz:undo", { bubbles: true, cancelable: true }),
  );
  return handled ? "handled" : "unhandled";
}
