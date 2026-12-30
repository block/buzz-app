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

/** `value` as last seen on screen. Hidden content that reads again as it
 * changes keeps what it has, and catches up when it shows. */
export function useShownValue<T>(value: T): T {
  const shown = usePanelShown();
  const [held, setHeld] = useState(value);
  if (shown && !Object.is(held, value)) setHeld(value);
  return shown ? value : held;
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
