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
  RECOVERY_TITLE,
  useShownRecoveries,
} from "../../features/relay/RecoveryNotice";
import { WarningCircleIcon } from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import {
  PopoverDescription,
  PopoverPopup,
  PopoverRoot,
  PopoverTitle,
  PopoverTrigger,
} from "../../shared/design-system/ui/Popover";
import { focusNextTopBarControl } from "../PluginUpdates";

const RETRYING = "Retrying automatically.";
/** Retry now restarts each recovery's delay sequence, so repeated clicks or a
 * held key within this long do nothing. */
export const RETRY_NOW_COOLDOWN_MS = 3_000;

/** The one relay recovery notice, in the top bar on every page: a warning
 * icon while any held community's recovery has lasted its quiet delay. Its
 * popover names those communities and offers Retry now; recovery keeps
 * retrying on its own either way, and the icon leaves when it succeeds. */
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
  const retriedAt = useRef(Number.NEGATIVE_INFINITY);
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
          icon shows, so the notice is announced once, not on every retry. */}
      <span role="status" className="sr-only">
        {shown && `${RECOVERY_TITLE}. ${RETRYING}`}
      </span>
      {shown && (
        <PopoverRoot>
          <PopoverTrigger
            render={
              <IconButton
                type="button"
                variant="chrome"
                aria-label={RECOVERY_TITLE}
                title={RECOVERY_TITLE}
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
            <div className="mt-3 flex justify-end">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  const now = performance.now();
                  if (now - retriedAt.current < RETRY_NOW_COOLDOWN_MS) return;
                  retriedAt.current = now;
                  for (const { recovery } of failing) recovery.retryNow();
                }}
              >
                Retry now
              </Button>
            </div>
          </PopoverPopup>
        </PopoverRoot>
      )}
    </span>
  );
}
