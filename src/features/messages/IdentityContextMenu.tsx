import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Contribution } from "../../plugins/contributions";
import {
  ContextMenuRoot,
  MenuItem,
  MenuPopup,
} from "../../shared/design-system/ui/Menu";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import type {
  ContributionReader,
  IdentityContextAction,
  IdentityContextTarget,
} from "../conversation/contracts";

const empty: readonly Contribution<IdentityContextAction>[] = [];
const emptySnapshot = () => empty;
const emptySubscribe = () => () => {};

function matches(
  action: IdentityContextAction,
  identity: IdentityContextTarget,
) {
  try {
    return action.matches(identity);
  } catch {
    return false;
  }
}

export function useIdentityContextMenu(
  registry: ContributionReader<IdentityContextAction> | undefined,
  pubkey: string | null | undefined,
  profiles: IdentityContextTarget["profiles"] | undefined,
) {
  const notify = useToastNotification();
  const hadSelection = useRef<boolean | undefined>(undefined);
  const [target, setTarget] = useState<{
    anchor: { getBoundingClientRect: () => DOMRect };
    focus: HTMLElement;
    identity: IdentityContextTarget;
  }>();
  const [open, setOpen] = useState(false);
  // Track changes only while a menu is open. There can be hundreds of rows.
  const entries = useSyncExternalStore(
    (target && registry?.subscribe) || emptySubscribe,
    (target && registry?.snapshot) || emptySnapshot,
    emptySnapshot,
  );
  const actions =
    target &&
    target.identity.profiles === profiles &&
    (pubkey === null || target.identity.pubkey === pubkey)
      ? entries.filter((action) => matches(action, target.identity))
      : [];
  const selected = () => {
    const selection = window.getSelection();
    return !!selection && !selection.isCollapsed && !!selection.toString();
  };
  const openAt = (
    identityKey: string | undefined,
    focus: HTMLElement,
    rect: DOMRect,
  ) => {
    if (!identityKey || !profiles) return false;
    const identity = { pubkey: identityKey, profiles };
    if (!registry?.snapshot().some((action) => matches(action, identity)))
      return false;
    setTarget({
      anchor: { getBoundingClientRect: () => rect },
      focus,
      identity,
    });
    setOpen(true);
    return true;
  };
  const show = (
    event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
  ) => {
    if (
      event.defaultPrevented ||
      !event.currentTarget.contains(event.target as Node)
    )
      return;
    const focus =
      (event.target instanceof Element &&
        event.target.closest<HTMLElement>(
          'button, [tabindex], [contenteditable="true"]',
        )) ||
      event.currentTarget;
    const bounds = focus.getBoundingClientRect();
    const rect =
      "clientX" in event && (event.clientX || event.clientY)
        ? new DOMRect(event.clientX, event.clientY, 0, 0)
        : new DOMRect(bounds.left, bounds.bottom, 0, 0);
    if (!openAt(pubkey ?? undefined, focus, rect)) return;
    event.preventDefault();
    event.stopPropagation();
    window.getSelection()?.removeAllRanges();
  };
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    hadSelection.current =
      event.button === 2 || (event.button === 0 && event.ctrlKey)
        ? selected()
        : undefined;
  };
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    // WebKit can select the name between the press and contextmenu.
    const preserveSelection = hadSelection.current ?? selected();
    hadSelection.current = undefined;
    if (!preserveSelection) show(event);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (
      (event.key === "ContextMenu" ||
        (event.shiftKey && event.key === "F10")) &&
      !selected()
    )
      show(event);
  };
  const popup = target && (
    <ContextMenuRoot
      open={open && actions.length > 0}
      onOpenChange={setOpen}
      onOpenChangeComplete={(next) => {
        if (!next) setTarget(undefined);
      }}
    >
      <MenuPopup
        size="compact"
        anchor={target.anchor}
        finalFocus={() => (target.focus.isConnected ? target.focus : false)}
      >
        {actions.map((action) => (
          <MenuItem
            key={action.key}
            onClick={async () => {
              if (
                !target.focus.isConnected ||
                !registry?.snapshot().includes(action) ||
                !matches(action, target.identity)
              )
                return;
              try {
                const confirmation = await action.run(target.identity);
                if (confirmation) notify(confirmation, "success");
              } catch {
                notify(
                  `Couldn't complete “${action.title}”. Try again.`,
                  "error",
                );
              }
            }}
          >
            {action.title}
          </MenuItem>
        ))}
      </MenuPopup>
    </ContextMenuRoot>
  );
  return { events: { onPointerDown, onContextMenu, onKeyDown }, popup, openAt };
}
