import { contentSelector } from "../useFloatingActionBar";

export { contentSelector };

export type Place = {
  id: string;
  top: number;
  owner?: true;
};

export type Landmark = Place & {
  line: boolean;
  messagePlace?: Place;
};

export function ownerElement(node: Node | null): HTMLElement | null {
  return (
    (node instanceof Element
      ? node
      : node?.parentElement
    )?.closest<HTMLElement>("[data-owner]") ?? null
  );
}

export function landmarkOffset(
  pane: HTMLElement,
  row: HTMLElement,
  line: boolean,
): number {
  const content = line ? row : (row.querySelector(contentSelector) ?? row);
  return content.getBoundingClientRect().top - pane.getBoundingClientRect().top;
}

export function scrollCover(pane: HTMLElement, row: HTMLElement): number {
  return (
    (Number.parseFloat(getComputedStyle(pane).scrollPaddingTop) || 0) +
    (Number.parseFloat(getComputedStyle(row).scrollMarginTop) || 0)
  );
}

export function messageElement(
  pane: HTMLElement,
  id: string,
): HTMLElement | undefined {
  const candidates =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? pane.querySelectorAll<HTMLElement>(
          `[data-message-id="${CSS.escape(id)}"]`,
        )
      : pane.querySelectorAll<HTMLElement>("[data-message-id]");
  for (const row of candidates) {
    if (row.dataset.messageId === id && !row.closest("[hidden]")) return row;
  }
  return undefined;
}

export function findLandmark(
  pane: HTMLElement,
  anchor: Landmark,
): HTMLElement | undefined {
  if (anchor.line) {
    const line = pane.querySelector<HTMLElement>(
      "[data-new-messages-boundary]",
    );
    return line && !line.closest("[hidden]") ? line : undefined;
  }
  return messageElement(pane, anchor.id);
}

export function intersectsViewport(
  pane: HTMLElement,
  row: HTMLElement,
): boolean {
  const port = pane.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  return box.bottom > port.top && box.top < port.bottom;
}

export function firstReadingRow(pane: HTMLElement): HTMLElement | undefined {
  const viewport = pane.getBoundingClientRect();
  let firstVisible: HTMLElement | undefined;
  let firstBelow: HTMLElement | undefined;

  for (const row of pane.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const box = row.getBoundingClientRect();
    if (box.bottom <= viewport.top || row.closest("[hidden]")) continue;
    if (box.top >= viewport.bottom) {
      firstBelow ??= row;
      continue;
    }
    firstVisible ??= row;
    // A partially scrolled root can share the viewport with an orphan. The
    // reply is what moves when an older page supplies its missing parent.
    if (!pane.scrollTop || row.closest("[data-owner]")) return row;
  }
  if (firstVisible) return firstVisible;
  for (const node of pane.querySelectorAll<HTMLElement>("[data-owner]")) {
    const rect = node.getBoundingClientRect();
    if (
      rect.bottom > viewport.top &&
      rect.top < viewport.bottom &&
      !node.closest("[hidden]") &&
      !node.querySelector("[data-message-id]")
    ) {
      return node;
    }
  }
  return firstBelow;
}

export function captureLandmark(
  pane: HTMLElement,
  preferred?: HTMLElement,
  line = false,
): Landmark | undefined {
  const row = preferred ?? firstReadingRow(pane);
  if (!row || row.closest("[hidden]")) return undefined;
  const owner = row.closest<HTMLElement>("[data-owner]");
  const id = line
    ? (owner?.dataset.owner ??
      row.parentElement?.querySelector<HTMLElement>("[data-message-id]")
        ?.dataset.messageId)
    : (row.dataset.messageId ?? row.dataset.owner);
  if (!id) return undefined;
  if (!line && row === owner) {
    return {
      id,
      top: landmarkOffset(pane, row, true),
      line: false,
      owner: true,
    };
  }
  const anchor: Landmark = { id, top: landmarkOffset(pane, row, line), line };
  if (line) {
    // A visit restores message content. The opening's divider can disappear
    // before Back/Forward returns to it, and its top differs from the byline.
    const message =
      owner &&
      [...owner.querySelectorAll<HTMLElement>("[data-message-id]")].find(
        (node) => !node.closest("[hidden]"),
      );
    if (message?.dataset.messageId) {
      anchor.messagePlace = {
        id: message.dataset.messageId,
        top: landmarkOffset(pane, message, false),
      };
    }
  }
  return anchor;
}
