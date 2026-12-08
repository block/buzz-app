import { createContext, useContext } from "react";

/** Where floating layers (menus, popovers, tooltips) mount. A conversation
 * window sets its own body so its layers open in that window, not the main one. */
export const PortalContainer = createContext<HTMLElement | null>(null);

export function usePortalContainer(): HTMLElement | undefined {
  return useContext(PortalContainer) ?? undefined;
}
