import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";
import { MagnifyingGlassIcon } from "../icons";
import { IconButton } from "./IconButton";
import { SearchField } from "./SearchField";
import styles from "./SearchToolbar.module.css";

export type SearchToolbarHandle = { focus(): void };

/** In compact panes, search borrows the actions' space until dismissed. */
export function SearchToolbar({
  ref,
  children,
  label,
  value,
  onBlur,
  onKeyDown,
  ...field
}: Pick<
  ComponentProps<typeof SearchField>,
  | "maxLength"
  | "placeholder"
  | "value"
  | "onValueChange"
  | "trailing"
  | "onBlur"
  | "onKeyDown"
> & {
  ref?: Ref<SearchToolbarHandle>;
  label: string;
  children: ReactNode;
}) {
  const input = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const [compact, setCompact] = useState(false);
  const [open, setOpen] = useState(false);
  const expanded = open || value.length > 0;

  // The container query gives the trigger a box only in compact mode.
  // Keep fading controls out of the tab order as soon as the transition starts.
  useLayoutEffect(() => {
    const button = trigger.current;
    if (!button || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setCompact(button.getClientRects().length > 0);
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      focus() {
        // Returning from an item should focus the visible control without opening it.
        const target =
          !expanded && trigger.current?.getClientRects().length
            ? trigger
            : input;
        target.current?.focus();
      },
    }),
    [expanded],
  );

  useLayoutEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  return (
    <div className={styles.toolbar} data-expanded={expanded || undefined}>
      <div className={styles.trigger} inert={expanded}>
        <IconButton
          ref={trigger}
          aria-label={label}
          size="sm"
          shape="round"
          icon={<MagnifyingGlassIcon size={16} aria-hidden="true" />}
          onClick={() => setOpen(true)}
        />
      </div>
      <div className={styles.field} inert={compact && !expanded}>
        <SearchField
          {...field}
          variant="capsule"
          label={label}
          value={value}
          inputRef={input}
          onFocus={() => setOpen(true)}
          onBlur={(event) => {
            setOpen(false);
            onBlur?.(event);
          }}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            if (
              event.defaultPrevented ||
              event.key !== "Escape" ||
              event.nativeEvent.isComposing ||
              value ||
              !compact
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            requestAnimationFrame(() => trigger.current?.focus());
          }}
        />
      </div>
      <div className={styles.actions} inert={compact && expanded}>
        {children}
      </div>
    </div>
  );
}
