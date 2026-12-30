import type { ComponentProps, ReactNode } from "react";
import styles from "./RowEnd.module.css";

/** The class for a sidebar row whose end follows the rules below. The row also
 * sets `data-row-end-actions` (see `RowEndActions`) and, while one of its
 * menus is open, `data-action-menu-open`. In a list whose rows may carry a mark
 * it sets `data-row-end-mark-column`, marked or not, so the controls line up. Its revealed controls carry
 * `data-row-end-action`. */
export const rowEndHost = styles.host as string;

/** How a row's revealed controls share its end: its one menu button fits beside
 * the live status, and a plugin's own actions, however many, swap with it. */
export type RowEndActions = "shift" | "swap";

/**
 * Everything at the end of a sidebar row, in one fixed order:
 *
 * - `live` is what is happening now: agents working or the temporary clock,
 *   then unread. It moves over for the row's one menu button, and hides for
 *   a plugin's actions.
 * - `mark` is what the conversation is, such as who can see it. It keeps the
 *   last spot, and the revealed controls sit just before it.
 */
export function RowEnd({ live, mark }: { live: ReactNode; mark?: ReactNode }) {
  return (
    <span className={styles.end}>
      <span className={styles.live}>{live}</span>
      {mark}
    </span>
  );
}

/** A `mark`'s artwork: one 16px icon, described in words by its row. */
export function RowEndMark(props: Omit<ComponentProps<"span">, "className">) {
  return <span {...props} className={styles.mark} data-row-end-mark="" />;
}
