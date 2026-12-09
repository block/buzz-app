import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type FocusEvent,
} from "react";
import type { Communities } from "../../features/communities/service";
import { communityName } from "../../features/communities/names";
import {
  CommunityRecoveryNotice,
  communityIdentity,
} from "../../features/federated-identity/CommunitySignIn";
import type { FederatedIdentity } from "../../features/federated-identity/service";
import {
  type HeldRecoveries,
  RECOVERY_RETRYING,
  RECOVERY_TITLE,
  useShownRecoveries,
} from "../../features/relay/RecoveryNotice";
import { WarningCircleIcon } from "../../shared/design-system/icons";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import {
  PopoverDescription,
  PopoverPopup,
  PopoverRoot,
  PopoverTitle,
  PopoverTrigger,
} from "../../shared/design-system/ui/Popover";
import { focusNextTopBarControl } from "../PluginUpdates";

/** The app-wide relay recovery notice: a warning icon in the top bar, on
 * every page, while any held community's recovery has lasted its quiet delay.
 * Its popover names those communities. Each composer says the same of its own
 * community. Recovery retries on its own, so there is no button to retry, and
 * the icon leaves when it succeeds. */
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
  const shown = failing.length > 0;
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
      {/* Mounted before it has text, and its text never changes while the
          icon shows, so it is announced once, not on every retry. */}
      <span role="status" className="sr-only">
        {shown && `${RECOVERY_TITLE}. ${RECOVERY_RETRYING}`}
      </span>
      {shown && (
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
            <PopoverDescription>{RECOVERY_RETRYING}</PopoverDescription>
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
