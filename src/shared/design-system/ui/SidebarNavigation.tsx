import type { ReactNode } from "react";
import { internal } from "../plugin-props";

/** One sidebar appearance. Hosts retain landmarks, framing, scrolling and behavior. */
export function SidebarNavigation({
  children,
  wrapSections = false,
}: {
  children: ReactNode;
  /** Settings groups wrap above content when the host becomes narrow. */
  wrapSections?: boolean;
}) {
  return (
    <div
      className="buzz-sidebar-navigation"
      data-wrap-sections={wrapSections || undefined}
    >
      {children}
    </div>
  );
}

export const plugin = internal(
  "The app sidebar; plugins add pages through the pages service.",
);
