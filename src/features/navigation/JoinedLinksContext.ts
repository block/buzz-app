import { createContext } from "react";
import type { JoinedLinks } from "./joined-links";

/** Finds the joined community a link names, for hosts that open links. */
export const JoinedLinksContext = createContext<JoinedLinks | undefined>(
  undefined,
);
