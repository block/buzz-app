import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
} from "react";
import type { Communities } from "../../features/communities/service";
import { communityName } from "../../features/communities/names";
import {
  CommunityRecoveryNotice,
  communityIdentity,
  useFirstSavedSignInTrouble,
} from "../../features/federated-identity/CommunitySignIn";
import type { FederatedIdentity } from "../../features/federated-identity/service";
import {
  type HeldRecoveries,
  RECOVERY_TITLE,
  useShownRecoveries,
} from "../../features/relay/RecoveryNotice";
import { WarningCircleIcon } from "../../shared/design-system/icons";
import { milliseconds } from "../../shared/design-system/milliseconds";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import {
  PopoverDescription,
  PopoverPopup,
  PopoverRoot,
  PopoverTitle,
  PopoverTrigger,
} from "../../shared/design-system/ui/Popover";
import { ToastNotice } from "../../shared/design-system/ui/Toast";
import { focusNextTopBarControl } from "../PluginUpdates";

const RETRYING = "Retrying automatically.";
/** After a toast, trouble that starts within this long of the last trouble
 * ending shows the icon alone. */
export const RECOVERY_TOAST_QUIET_MS = 15 * 60_000;

/** A copy of the toast card as it stands, to move after Sonner drops the card. */
function copyOf(card: HTMLElement | undefined) {
  if (!card?.animate || matchMedia("(prefers-reduced-motion: reduce)").matches)
    return undefined;
  const { left, top, width, height } = card.getBoundingClientRect();
  if (width <= 0 || height <= 0) return undefined;
  const copy = card.cloneNode(true) as HTMLElement;
  for (const named of copy.querySelectorAll("[id]"))
    named.removeAttribute("id");
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  Object.assign(copy.style, {
    position: "fixed",
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
    margin: "0",
    zIndex: "var(--layer-toast)",
    pointerEvents: "none",
  });
  card.style.visibility = "hidden";
  return copy;
}

/** Shrinks the copy into the icon, so the eye follows the notice there. */
function shrinkInto(icon: Element, copy: HTMLElement) {
  document.body.append(copy);
  const from = copy.getBoundingClientRect();
  const to = icon.getBoundingClientRect();
  const dx = to.left + to.width / 2 - from.left - from.width / 2;
  const dy = to.top + to.height / 2 - from.top - from.height / 2;
  const done = () => copy.remove();
  const tokens = getComputedStyle(copy);
  copy
    .animate(
      [
        { transform: "none", opacity: 1 },
        { opacity: 1, offset: 0.6 },
        {
          transform: `translate(${dx}px, ${dy}px) scale(${to.width / from.width})`,
          opacity: 0,
        },
      ],
      {
        duration:
          milliseconds(tokens.getPropertyValue("--duration-settle").trim()) ||
          220,
        easing: tokens.getPropertyValue("--easing-settle").trim() || "ease",
      },
    )
    .finished.then(done, done);
}

/** The one relay recovery notice, on every page, while any held community's
 * recovery has lasted its quiet delay. It starts as a toast; dismissing the
 * toast leaves a warning icon in the top bar, whose popover names those
 * communities. Trouble that returns soon after a toast shows the icon alone.
 * Recovery retries on its own, so neither offers a button to retry, and both
 * leave when it succeeds. */
export function ConnectionWarning({
  sessions,
  communities,
  identity,
}: {
  sessions: HeldRecoveries;
  communities: Pick<Communities, "snapshot" | "subscribe">;
  identity?: FederatedIdentity | undefined;
}) {
  const failing = useShownRecoveries(sessions);
  const { memberships } = useSyncExternalStore(
    communities.subscribe,
    communities.snapshot,
    communities.snapshot,
  );
  const root = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const dismissed = useRef<HTMLElement | undefined>(undefined);
  const shown = failing.length > 0;
  // `toast`: the toast is up. `quiet`: this trouble began without one.
  const [notice, setNotice] = useState({
    shown: false,
    toast: false,
    quiet: false,
    endedAt: Number.NEGATIVE_INFINITY,
  });
  if (notice.shown !== shown) {
    const now = performance.now();
    const toast = shown && now - notice.endedAt >= RECOVERY_TOAST_QUIET_MS;
    setNotice({
      shown,
      toast,
      quiet: shown && !toast,
      endedAt: shown ? notice.endedAt : now,
    });
  }
  // The toast has room for one line: what on this device holds up the first
  // failing community that says so. The popover says it per community.
  const detail = useFirstSavedSignInTrouble(
    useMemo(
      () => failing.map(({ origin }) => communityIdentity(identity, origin)),
      [failing, identity],
    ),
  );
  // The icon mounts in the render that follows a dismissal.
  useLayoutEffect(() => {
    const copy = dismissed.current;
    dismissed.current = undefined;
    const icon = root.current?.querySelector("button");
    if (copy && icon) shrinkInto(icon, copy);
  });
  // Recovery removes the icon, and its popover, while one may hold focus. A
  // removed element does not always report blur, so check where focus landed.
  useEffect(() => {
    if (shown || !focused.current) return;
    focused.current = false;
    const active = document.activeElement;
    if (!active || active === document.body)
      focusNextTopBarControl(root.current);
  }, [shown]);
  // The popover is portaled, so its focus reaches here through React only.
  const track = {
    onFocus: () => {
      focused.current = true;
    },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      const next = event.relatedTarget as Node | null;
      focused.current =
        !!next &&
        (event.currentTarget.contains(next) || !!popup.current?.contains(next));
    },
  };
  return (
    <span ref={root} className="contents" {...track}>
      {/* The toast announces itself. Trouble that shows the icon alone is
          announced here: mounted before it has text, and its text never
          changes while the icon shows, so once, not on every retry. */}
      <span role="status" className="sr-only">
        {shown && notice.quiet && `${RECOVERY_TITLE}. ${RETRYING}`}
      </span>
      {shown && notice.toast && (
        <ToastNotice
          title={RECOVERY_TITLE}
          description={detail ? `${detail} ${RETRYING}` : RETRYING}
          tone="info"
          onDismiss={(card) => {
            dismissed.current = copyOf(card);
            setNotice((now) => ({ ...now, toast: false }));
          }}
        />
      )}
      {shown && notice.shown && !notice.toast && (
        <PopoverRoot>
          <PopoverTrigger
            openOnHover="preview"
            render={
              <IconButton
                type="button"
                variant="chrome"
                aria-label={RECOVERY_TITLE}
                icon={<WarningCircleIcon size={16} className="text-warning" />}
              />
            }
          />
          <PopoverPopup ref={popup} align="end" size="compact">
            <PopoverTitle>{RECOVERY_TITLE}</PopoverTitle>
            <PopoverDescription>{RETRYING}</PopoverDescription>
            <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
              {failing.map(({ id, origin }) => {
                const membership = memberships.find((m) => m.id === id);
                return (
                  <CommunityRecoveryNotice
                    key={id}
                    name={membership ? communityName(membership) : id}
                    identity={communityIdentity(identity, origin)}
                  />
                );
              })}
            </ul>
          </PopoverPopup>
        </PopoverRoot>
      )}
    </span>
  );
}
