import { useRef } from "react";
import { Input } from "./Input";

/** Edits a name in place of where it shows, focused with its text selected.
 * Enter or leaving saves, Escape cancels; `onDone` gets undefined when the
 * name is unchanged or cancelled, so a blank name is the caller's to read.
 * `returnFocus` names what Enter and Escape give focus back to; leaving keeps
 * focus where it went. */
export function RenameField({
  name,
  label,
  onDone,
  returnFocus,
}: {
  name: string;
  /** The field's accessible name, such as "Tab name". */
  label: string;
  onDone(name: string | undefined): void;
  /** Looked up from the field before it closes, while it is still placed. */
  returnFocus?:
    | ((field: HTMLInputElement) => HTMLElement | null | undefined)
    | undefined;
}) {
  const done = useRef(false);
  const initial = useRef(name);
  const finish = (input: HTMLInputElement, next: string | undefined) => {
    if (done.current) return;
    done.current = true;
    const target = returnFocus?.(input);
    onDone(next?.trim() === initial.current ? undefined : next);
    if (input === document.activeElement) target?.focus();
  };
  return (
    <Input
      controlSize="sm"
      aria-label={label}
      defaultValue={name}
      autoFocus
      // The field keeps its own text menu and middle-click paste rather than
      // its owner's.
      onContextMenu={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onAuxClick={(event) => event.stopPropagation()}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => finish(event.currentTarget, event.currentTarget.value)}
      onKeyDown={(event) => {
        // A tab list would take arrows, Home and End at either end of the
        // text; other keys still reach the app's shortcuts.
        if (
          event.key.startsWith("Arrow") ||
          event.key === "Home" ||
          event.key === "End"
        )
          event.stopPropagation();
        // WebKit's IME commit Enter arrives after composition ends.
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
          return;
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(
            event.currentTarget,
            event.key === "Enter" ? event.currentTarget.value : undefined,
          );
        }
      }}
    />
  );
}
