import { ScrollEdgeMaterial } from "./ScrollEdgeMaterial";
import { internal } from "../plugin-props";

/** Shared progressive blur and surface fade behind dialog chrome.
 * Hosts place the material; the shared dialog recipe owns its optical layers. */
export function DialogBarMaterial({
  className = "",
}: {
  className?: string | undefined;
}) {
  return (
    <ScrollEdgeMaterial
      edge="top"
      className={`buzz-dialog-bar-material ${className}`}
    />
  );
}

export const plugin = internal("Part of Dialog's own chrome.");
