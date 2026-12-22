import { UserIcon } from "../../shared/design-system/icons";
import { selectionHolds } from "./selection-holds";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Contribution } from "../../plugins/contributions";
import {
  ContextMenuRoot,
  MenuItem,
  MenuIcon,
  MenuPopup,
} from "../../shared/design-system/ui/Menu";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import type {
  ContributionReader,
  IdentityContextAction,
  IdentityContextTarget,
} from "../conversation/contracts";
import { profileTarget } from "../profiles/target";

export type IdentityProfileNavigation = {
  open(target: string, trigger: HTMLElement): boolean;
  canOpen?: ((target: string) => boolean) | undefined;
  destination?: string;
};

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

type Registry = ContributionReader<IdentityContextAction> | undefined;
type Person = {
  registry: Registry;
  identity: IdentityContextTarget;
  focus: HTMLElement;
  navigation: IdentityProfileNavigation | undefined;
};

// A sent identity contributes to the same bubbling event as the message.
// The row (or its shared list menu) still owns selection, anchoring and focus.
const people = new WeakMap<Event, Person>();
export function messageIdentity(event: Event) {
  return people.get(event);
}
export function messageIdentityEvents(
  registry: Registry,
  pubkey: string | null | undefined,
  profiles: IdentityContextTarget["profiles"] | undefined,
  navigation?: IdentityProfileNavigation,
) {
  const attach = (
    event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
  ) => {
    if (
      (!registry && !navigation) ||
      !pubkey ||
      !profiles ||
      !event.currentTarget.contains(event.target as Node)
    )
      return;
    people.set(event.nativeEvent, {
      registry,
      identity: { pubkey, profiles },
      focus: event.currentTarget,
      navigation,
    });
  };
  return {
    onContextMenu: attach,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (
        event.key === "ContextMenu" ||
        (event.key === "F10" && event.shiftKey)
      )
        attach(event);
    },
  };
}

function destinationFor(
  navigation: IdentityProfileNavigation | undefined,
  key: string,
) {
  if (!navigation) return;
  const destination = navigation.destination ?? profileTarget(key);
  if (destination && (!navigation.canOpen || navigation.canOpen(destination)))
    return destination;
}

function matching(
  entries: readonly Contribution<IdentityContextAction>[],
  identity: IdentityContextTarget,
) {
  return entries
    .filter((action) => matches(action, identity))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export function MessageIdentityItems({
  person,
  afterClose,
}: {
  person: Person;
  afterClose: (action: () => void) => void;
}) {
  const { registry, identity, focus, navigation } = person;
  const entries = useSyncExternalStore(
    registry?.subscribe ?? emptySubscribe,
    registry?.snapshot ?? emptySnapshot,
    emptySnapshot,
  );
  const destination = destinationFor(navigation, identity.pubkey);
  return (
    <IdentityItems
      registry={registry}
      identity={identity}
      focus={focus}
      destination={destination}
      actions={matching(entries, identity)}
      openProfile={() =>
        afterClose(() => {
          if (!focus.isConnected || !destination) return;
          focus.focus({ preventScroll: true });
          navigation?.open(destination, focus);
        })
      }
    />
  );
}

function IdentityItems({
  focus,
  registry,
  identity,
  actions,
  destination,
  openProfile,
}: Omit<Person, "navigation"> & {
  actions: readonly Contribution<IdentityContextAction>[];
  destination: string | undefined;
  openProfile: () => void;
}) {
  const notify = useToastNotification();
  return (
    <>
      {destination && (
        <MenuItem
          onClick={() => {
            if (!focus.isConnected) return;
            openProfile();
          }}
        >
          <MenuIcon>
            <UserIcon />
          </MenuIcon>
          Open profile
        </MenuItem>
      )}
      {actions.map((action) => (
        <MenuItem
          key={action.key}
          onClick={async () => {
            if (
              !focus.isConnected ||
              !registry?.snapshot().includes(action) ||
              !matches(action, identity)
            )
              return;
            try {
              const confirmation = await action.run(identity);
              if (confirmation) notify(confirmation, "success");
            } catch {
              notify(
                `Couldn't complete “${action.title}”. Try again.`,
                "error",
              );
            }
          }}
        >
          <MenuIcon>{null}</MenuIcon>
          {action.title}
        </MenuItem>
      ))}
    </>
  );
}

export function useIdentityContextMenu(
  registry: ContributionReader<IdentityContextAction> | undefined,
  pubkey: string | null | undefined,
  profiles: IdentityContextTarget["profiles"] | undefined,
  navigation?: IdentityProfileNavigation,
) {
  const hadSelection = useRef<boolean | undefined>(undefined);
  const openedProfile = useRef(false);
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
  const identity =
    target &&
    target.identity.profiles === profiles &&
    (pubkey === null || target.identity.pubkey === pubkey)
      ? target.identity
      : undefined;
  const destination = identity && destinationFor(navigation, identity.pubkey);
  const actions = identity ? matching(entries, identity) : [];
  const openAt = (
    identityKey: string | undefined,
    focus: HTMLElement,
    rect: DOMRect,
  ) => {
    if (!identityKey || !profiles) return false;
    const identity = { pubkey: identityKey, profiles };
    if (
      !destinationFor(navigation, identityKey) &&
      !registry?.snapshot().some((action) => matches(action, identity))
    )
      return false;
    openedProfile.current = false;
    setTarget({
      anchor: { getBoundingClientRect: () => rect },
      focus,
      identity,
    });
    setOpen(true);
    return true;
  };
  const show = (event: MouseEvent<HTMLElement>) => {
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
    const rect = new DOMRect(event.clientX, event.clientY, 0, 0);
    if (!openAt(pubkey ?? undefined, focus, rect)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!focus.isContentEditable) window.getSelection()?.removeAllRanges();
  };
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    hadSelection.current =
      event.button === 2 || (event.button === 0 && event.ctrlKey)
        ? selectionHolds(event.nativeEvent)
        : undefined;
  };
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    // WebKit can select the name between the press and contextmenu.
    const preserveSelection =
      hadSelection.current ?? selectionHolds(event.nativeEvent);
    hadSelection.current = undefined;
    if (!preserveSelection) show(event);
  };
  // The popup can paint before it takes focus. An immediate Escape still
  // reaches the editor, where it would otherwise discard the unsaved edit.
  useLayoutEffect(() => {
    if (!open || !target) return;
    const editor = target.focus;
    const dismiss = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229)
        return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    editor.addEventListener("keydown", dismiss, true);
    return () => editor.removeEventListener("keydown", dismiss, true);
  }, [open, target]);
  const popup = target && (
    <ContextMenuRoot
      open={open && (!!destination || actions.length > 0)}
      onOpenChange={setOpen}
      onOpenChangeComplete={(next) => {
        if (!next) setTarget(undefined);
      }}
    >
      <MenuPopup
        size="compact"
        anchor={target.anchor}
        finalFocus={() =>
          !openedProfile.current && target.focus.isConnected
            ? target.focus
            : false
        }
      >
        <IdentityItems
          registry={registry}
          identity={target.identity}
          focus={target.focus}
          destination={destination}
          actions={actions}
          openProfile={() => {
            if (!destination) return;
            target.focus.focus({ preventScroll: true });
            openedProfile.current =
              navigation?.open(destination, target.focus) === true;
          }}
        />
      </MenuPopup>
    </ContextMenuRoot>
  );
  return { events: { onPointerDown, onContextMenu }, popup, openAt };
}
