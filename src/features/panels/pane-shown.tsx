import { createContext, useContext, useState, type ReactNode } from "react";

/** Retained panel content stays mounted while its tab is not selected or its
 * dock is collapsed. */
const PaneShown = createContext(true);

/** Whether this content is on screen as far as its panel hosts know: its tab
 * is selected and its dock is open. True outside any host. Content that reads
 * the relay can wait until it is shown, and read again when it shows again,
 * as when a link returns to its retained tab. */
export function usePanelShown() {
  return useContext(PaneShown);
}

/** Counts `value`'s changes, for content that reads again on each. Hidden, the
 * count waits; it catches up when shown, even if `value` has changed back. */
export function useShownChanges(value: string): number {
  const shown = usePanelShown();
  const [seen, setSeen] = useState({ value, changes: 0, shown: 0 });
  const changes = seen.changes + Number(value !== seen.value);
  const held = shown ? changes : seen.shown;
  if (changes !== seen.changes || held !== seen.shown)
    setSeen({ value, changes, shown: held });
  return held;
}

/** Content under a host that may hide it; nested hosts all have to show it.
 * Pass `reset` when a portal escapes a covered owner tab into a peer tab slot. */
export function PaneShownScope({
  shown,
  reset = false,
  children,
}: {
  shown: boolean;
  reset?: boolean;
  children: ReactNode;
}) {
  const outer = useContext(PaneShown);
  return (
    <PaneShown.Provider value={reset ? shown : outer && shown}>
      {children}
    </PaneShown.Provider>
  );
}
