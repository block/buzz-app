import styles from "./ScrollEdgeMaterial.module.css";
import { internal } from "../plugin-props";

/** Surface fade and progressive blur behind sticky chrome; its contents stay sharp. */
export function ScrollEdgeMaterial({
  edge,
  className,
}: {
  edge: "top" | "bottom";
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={`${styles.root} ${className ?? ""}`}
      data-edge={edge}
    >
      <span />
      <span />
      <span />
    </div>
  );
}

export const plugin = internal("Part of the host's sticky chrome.");
