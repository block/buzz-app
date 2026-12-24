import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
  type RefObject,
} from "react";
import {
  ArrowClockwiseIcon,
  CircleNotchIcon,
  WarningCircleIcon,
} from "./design-system/icons";
import { Button } from "./design-system/ui/Button";
import { IconButton } from "./design-system/ui/IconButton";
import {
  PopoverPopup,
  PopoverRoot,
  PopoverTrigger,
} from "./design-system/ui/Popover";
import styles from "./LoadStatusIndicator.module.css";

const noHoverQuery = "(hover: none)";
function subscribeNoHover(listener: () => void) {
  const media =
    typeof window !== "undefined" ? window.matchMedia?.(noHoverQuery) : null;
  media?.addEventListener("change", listener);
  return () => media?.removeEventListener("change", listener);
}
const readNoHover = () =>
  typeof window !== "undefined" && !!window.matchMedia?.(noHoverQuery).matches;

export type LoadStatusIndicatorProps = {
  state: "error" | "reconnecting" | "idle";
  /** Accessible button label, such as "Retry thread" or "Refresh". */
  label: string;
  /** Tooltip on hover devices, announced to screen readers, and shown as text
   * on no-hover devices or when `onRetry` is omitted. */
  reason: string;
  pending?: boolean | undefined;
  /** Omit when retrying cannot fix the failure (for example, a deleted target). */
  onRetry?: (() => void) | undefined;
  /** Keep a single inline icon on no-hover (touch) devices and reveal `reason`
   * and Retry in a compact popover on tap. */
  touchPopover?: boolean | undefined;
  /** Accessible trigger name for the touch popover button (what tapping opens),
   * such as "Agent list problem". Defaults to `label`. */
  touchLabel?: string | undefined;
  /** Element to focus if this indicator unmounts while its control holds focus. */
  focusAfter?: RefObject<HTMLElement | null> | undefined;
  buttonRef?: Ref<HTMLButtonElement> | undefined;
  className?: string | undefined;
};

/** Compact inline indicator for reconnecting, idle refresh, and terminal load
 * failures. Mirrors Activity's toolbar icon pattern across hover and touch
 * devices without replacing the surrounding content. */
export function LoadStatusIndicator({
  state,
  label,
  reason,
  pending = false,
  onRetry,
  touchPopover = false,
  touchLabel,
  focusAfter,
  buttonRef,
  className,
}: LoadStatusIndicatorProps) {
  const noHover = useSyncExternalStore(
    subscribeNoHover,
    readNoHover,
    () => false,
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const popup = useRef<HTMLDivElement | null>(null);
  const attachButton = useCallback(
    (element: HTMLButtonElement | null) => {
      button.current = element;
      if (typeof buttonRef === "function") buttonRef(element);
      else if (buttonRef) buttonRef.current = element;
    },
    [buttonRef],
  );
  useLayoutEffect(
    () => () => {
      if (!focusAfter) return;
      const active = document.activeElement;
      if (
        active === button.current ||
        (active instanceof Node && !!popup.current?.contains(active))
      )
        focusAfter.current?.focus();
    },
    [focusAfter],
  );
  const role =
    state === "error"
      ? "alert"
      : state === "reconnecting"
        ? "status"
        : undefined;
  const icon =
    state === "error" ? (
      <WarningCircleIcon aria-hidden="true" />
    ) : state === "reconnecting" ? (
      <CircleNotchIcon
        aria-hidden="true"
        className="motion-safe:animate-spin"
      />
    ) : (
      <ArrowClockwiseIcon aria-hidden="true" />
    );
  const rootClass = className
    ? `${styles.indicator} ${className}`
    : styles.indicator;
  const useTouchPopover = !!onRetry && touchPopover && noHover;
  const popoverLabel = touchLabel ?? label;
  return (
    <span className={rootClass} {...(role ? { role } : {})}>
      {useTouchPopover ? (
        <>
          <span className="sr-only">{reason}</span>
          <PopoverRoot open={detailsOpen} onOpenChange={setDetailsOpen}>
            <PopoverTrigger
              render={
                <IconButton
                  ref={attachButton}
                  size="xs"
                  variant={state === "error" ? "destructive" : "ghost"}
                  aria-label={popoverLabel}
                  title={reason}
                  loading={pending}
                  icon={icon}
                />
              }
            />
            <PopoverPopup
              ref={popup}
              side="bottom"
              align="end"
              sideOffset={4}
              size="compact"
              aria-label={popoverLabel}
              finalFocus={() =>
                button.current?.isConnected
                  ? true
                  : (focusAfter?.current ?? false)
              }
            >
              <div className={styles.popover}>
                <p className="text-caption text-subtle">{reason}</p>
                <Button
                  variant="subtle"
                  size="sm"
                  type="button"
                  aria-label={label}
                  onClick={() => {
                    setDetailsOpen(false);
                    onRetry();
                  }}
                >
                  Retry
                </Button>
              </div>
            </PopoverPopup>
          </PopoverRoot>
        </>
      ) : onRetry ? (
        <>
          {state === "error" ? (
            <span className={`sr-only ${styles.text} text-caption text-subtle`}>
              {reason}
            </span>
          ) : state === "reconnecting" ? (
            <span className="sr-only">{reason}</span>
          ) : null}
          <IconButton
            ref={attachButton}
            size="xs"
            variant={state === "error" ? "destructive" : "ghost"}
            aria-label={label}
            title={reason}
            loading={pending}
            icon={icon}
            onClick={onRetry}
          />
        </>
      ) : (
        <>
          <span className={styles.icon} aria-hidden="true">
            {state === "error" ? (
              <WarningCircleIcon size={16} aria-hidden="true" />
            ) : (
              icon
            )}
          </span>
          <span className="text-caption text-subtle">{reason}</span>
        </>
      )}
    </span>
  );
}
