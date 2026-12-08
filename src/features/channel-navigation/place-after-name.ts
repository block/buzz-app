/**
 * Keeps a row's overlay slot over the space its name reserves, so controls
 * that follow the name sit beside the row's button instead of inside it.
 * `space` names the reserved element's data attribute.
 */
export function placeAfterName(slot: HTMLElement, space: string) {
  const row = slot.parentElement;
  const reserved = row?.querySelector<HTMLElement>(`[${space}]`);
  const name = reserved?.parentElement;
  if (!row || !reserved || !name) return () => {};
  const measure = () => {
    // A hovered control holds still: revealed row actions would otherwise move
    // it out from under the pointer. It catches up when the pointer leaves.
    if (slot.matches(":hover")) return;
    const box = row.getBoundingClientRect();
    const rect = reserved.getBoundingClientRect();
    // Layout pixels: a transformed sidebar scales both boxes alike.
    const scale = row.offsetWidth ? box.width / row.offsetWidth : 1;
    slot.style.left = `${(rect.left - box.left) / scale}px`;
    slot.style.top = `${(rect.top + rect.height / 2 - box.top) / scale}px`;
  };
  measure();
  slot.addEventListener("pointerleave", measure);
  if (typeof ResizeObserver === "undefined")
    return () => slot.removeEventListener("pointerleave", measure);
  // The space moves only as the label, the name, the row or the space resizes.
  // The label matters alone when revealed actions shrink an already truncated
  // name: the hover reserve is a margin, outside the space's observed box.
  const observer = new ResizeObserver(measure);
  const label = name.firstElementChild;
  for (const target of [row, name, reserved, ...(label ? [label] : [])])
    observer.observe(target);
  return () => {
    slot.removeEventListener("pointerleave", measure);
    observer.disconnect();
  };
}
