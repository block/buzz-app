import { createContext } from "react";

/** Set around the cards drawn in the side window: their rows open there, not in main. */
export const SideWindowRoute = createContext<Readonly<{
  selected: string | undefined;
  open: (id: string) => void;
}> | null>(null);
