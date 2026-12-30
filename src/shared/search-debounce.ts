import { useEffect, useState } from "react";

/** How long typing must pause before a search reaches the relay. */
export const SEARCH_DEBOUNCE_MS = 300;
/** The shortest typed text sent to the relay as a search. */
export const SEARCH_MIN_CHARS = 2;

/** Whether typed `text` is long enough to search the relay. */
export function searchable(text: string) {
  return text.trim().length >= SEARCH_MIN_CHARS;
}

/** The shortest last word the relay's prefix search matches for messages and
 * verified profile names. It answers a shorter one with no hits rather than
 * rank most of what it indexes. Profile names match from one character. */
export const PREFIX_SEARCH_MIN_CHARS = 3;

/** Whether the last word of typed `text` is long enough for prefix search. */
export function prefixSearchable(text: string) {
  const last = text.trim().split(/\s+/).at(-1) ?? "";
  return [...last].length >= PREFIX_SEARCH_MIN_CHARS;
}

/** The part of typed `text` prefix search can answer: without last words that
 * are still too short, so typing one keeps the results of the words before
 * it. Empty when every word is too short. */
export function prefixSearchText(text: string) {
  let kept = text.trim();
  while (kept && !prefixSearchable(kept))
    kept = kept.replace(/\S+$/, "").trimEnd();
  return kept;
}

/** Runs `search` once typing pauses. Call the returned cleanup from the
 * effect that owns the search, alongside aborting its request. */
export function searchDebounce(search: () => void, ms = SEARCH_DEBOUNCE_MS) {
  const timer = setTimeout(search, ms);
  return () => clearTimeout(timer);
}

/** `value` once it has stopped changing for `ms`. */
export function useDebounced<T>(value: T, ms = SEARCH_DEBOUNCE_MS) {
  const [settled, setSettled] = useState(value);
  useEffect(() => searchDebounce(() => setSettled(value), ms), [value, ms]);
  return settled;
}
