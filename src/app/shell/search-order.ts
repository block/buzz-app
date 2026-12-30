import { useState } from "react";
import type { SearchGroup } from "./SearchChoices";

/** The groups of a search, by label, and their rows, by key, in the order
 * they were in when it closed. A choice just made, or messages received
 * since, would otherwise reorder them. */
export type SearchOrder = { labels: string[]; rows: string[] };

/** `items` in the kept order of their keys, then any it doesn't have. */
function inOrder<T>(
  items: readonly T[],
  kept: readonly string[],
  keyOf: (item: T) => string,
) {
  const places = new Map(kept.map((key, index) => [key, index]));
  const place = (item: T) => places.get(keyOf(item)) ?? kept.length;
  return [...items].sort((a, b) => place(a) - place(b));
}

/** `groups` in the kept order, where any is kept. The group that `lead`s
 * by date orders its own rows, so a newer message goes first. */
export function keepOrder(
  groups: SearchGroup[],
  kept: { labels: string[]; rows?: string[] } | undefined,
  ranked: boolean,
  lead: string | undefined,
) {
  if (!kept) return groups;
  const { labels, rows } = kept;
  const ordered = ranked
    ? inOrder(groups, labels, ({ label }) => label)
    : groups;
  if (!rows) return ordered;
  return ordered.map((group) =>
    group.label === lead
      ? group
      : {
          ...group,
          destinations: inOrder(group.destinations, rows, ({ key }) => key),
        },
  );
}

/** The order to keep for `groups` as shown. */
export function orderOf(
  groups: readonly SearchGroup[],
  isAction: (key: string) => boolean = () => false,
): SearchOrder {
  const shown = groups.filter((group) => group.destinations.length);
  return {
    labels: shown.map(({ label }) => label),
    rows: shown
      .flatMap(({ destinations }) => destinations.map(({ key }) => key))
      .filter((key) => !isAction(key)),
  };
}

/** Calls `reset` when text is typed over the text a kept search reopened
 * with, which starts a new search. Adding to that text goes on with it. */
export function useTypedOver(kept: boolean, query: string, reset: () => void) {
  const [reopened, setReopened] = useState(kept ? query : undefined);
  if (reopened === undefined || reopened === query) return;
  setReopened(undefined);
  if (!query.startsWith(reopened)) reset();
}
