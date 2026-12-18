import {
  ArrowSquareOutIcon,
  ArrowsInIcon,
} from "../../shared/design-system/icons";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { SidebarGroupIcon } from "./SidebarGroupIcon";
import { SidebarSection } from "./SidebarSection";
import { SidebarStarIcon } from "./SidebarStarIcon";
import {
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuIcon,
  MenuItem,
  MenuPopup,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from "../../shared/design-system/ui/Menu";
import { Button } from "../../shared/design-system/ui/Button";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import type { ChannelMessage } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { EmptyState } from "../../shared/design-system/ui/EmptyState";
import {
  openConversationWindow,
  type WindowTarget,
} from "../../features/popout/conversation-windows";
import {
  secondaryWindow,
  sideWindow,
} from "../../features/popout/second-window";
import {
  sideWindowCapable,
  sideWindowSections,
} from "../../features/popout/side-window";
import { sidebarSections } from "./sidebar-sections";

/** Windows open only on a gesture, so the item opens it in its own click. */
export function OpenInWindowItem({
  target,
  label,
  children = "Open in new window",
}: {
  target: WindowTarget;
  label: string;
  children?: string;
}) {
  const toast = useToastNotification();
  return (
    <MenuItem
      onClick={(event) => {
        const from = event.currentTarget.ownerDocument.defaultView ?? window;
        if (!openConversationWindow(target, label, from))
          toast("Couldn't open a new window", "error");
      }}
    >
      <MenuIcon>
        <ArrowSquareOutIcon size={16} aria-hidden="true" />
      </MenuIcon>
      {children}
    </MenuItem>
  );
}

/** A thread root with replies, or a reply: something with a thread to open. */
export const opensThreadWindow = (message: ChannelMessage) =>
  !!message.threadRootId || message.replyCount > 0;

export const threadWindowTarget = (message: ChannelMessage): WindowTarget => ({
  channelId: message.channelId,
  threadId: message.threadRootId ?? message.id,
});

export function threadWindowLabel(
  message: ChannelMessage,
  session: RelaySession,
) {
  const name = session.channels
    .list()
    .channels.find((channel) => channel.id === message.channelId)?.name;
  return name ? `Thread in #${name}` : "Thread";
}

/** Moves a sidebar section into the side window, opening it, or brings it back to main. */
export function SideWindowItem({
  scope,
  sectionKey,
  onDone,
}: {
  scope: string;
  sectionKey: string;
  onDone?: () => void;
}) {
  const toast = useToastNotification();
  const inSide = useSyncExternalStore(sideWindowSections.subscribe, () =>
    sideWindowSections.has(scope, sectionKey),
  );
  const open = useSyncExternalStore(sideWindow.subscribe, () =>
    sideWindow.shows(scope),
  );
  // Set aside while the window is closed: the item reopens it.
  const shown = inSide && open;
  return (
    <MenuItem
      onClick={() => {
        onDone?.();
        if (shown) {
          sideWindowSections.remove(scope, sectionKey);
          if (!sideWindowSections.snapshot(scope).length) sideWindow.close();
          return;
        }
        sideWindowSections.add(scope, sectionKey);
        if (!sideWindow.open(scope)) {
          if (!inSide) sideWindowSections.remove(scope, sectionKey);
          toast("Couldn't open a new window", "error");
        }
      }}
    >
      <MenuIcon>
        <ArrowSquareOutIcon size={16} aria-hidden="true" />
      </MenuIcon>
      {shown
        ? "Move back to main window"
        : inSide
          ? "Open side window"
          : "Show in side window"}
    </MenuItem>
  );
}

/** Picks the side window's sections in one place, and pops them all out or back in. */
export function SideWindowMenu({
  session,
  scope,
}: {
  session: RelaySession;
  scope: string;
}) {
  if (secondaryWindow) return <SideWindowBar scope={scope} />;
  return <MainSideWindowMenu session={session} scope={scope} />;
}

/** The side window only offers its way back; main picks what it shows. It
 * tells main which community it shows, so main sets aside only those sections. */
function SideWindowBar({ scope }: { scope: string }) {
  useEffect(() => sideWindow.showing(scope), [scope]);
  const chosen = useSyncExternalStore(sideWindowSections.subscribe, () =>
    sideWindowSections.snapshot(scope),
  );
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        aria-label="Pop back into main window"
        onClick={() => sideWindow.close()}
      >
        <ArrowsInIcon size={14} aria-hidden="true" />
        Pop back in
      </Button>
      {!chosen.length && (
        <EmptyState
          frame="none"
          level={4}
          icon={<ArrowSquareOutIcon size={20} aria-hidden="true" />}
          title="Nothing popped out here"
          description="Pick this community's sections from Side window in the main window."
        />
      )}
    </>
  );
}

function MainSideWindowMenu({
  session,
  scope,
}: {
  session: RelaySession;
  scope: string;
}) {
  const toast = useToastNotification();
  const preferences = useSyncExternalStore(
    session.sidebarPreferences.subscribe,
    session.sidebarPreferences.snapshot,
  );
  const sections = useMemo(
    () =>
      sidebarSections([], preferences.data).filter((section) =>
        sideWindowCapable(section.key),
      ),
    [preferences],
  );
  const chosen = useSyncExternalStore(sideWindowSections.subscribe, () =>
    sideWindowSections.snapshot(scope),
  );
  const open = useSyncExternalStore(sideWindow.subscribe, sideWindow.isOpen);
  // Picks for sections since deleted stay saved but aren't counted.
  const count = sections.filter((section) =>
    chosen.includes(section.key),
  ).length;
  return (
    <MenuRoot>
      <MenuTrigger
        render={
          <Button
            variant={open ? "outline" : "ghost"}
            size="sm"
            aria-label={
              open ? "Side window, popped out" : "Side window, popped in"
            }
          >
            <ArrowSquareOutIcon size={14} aria-hidden="true" />
            {count ? `Side window · ${count}` : "Side window"}
          </Button>
        }
      />
      <MenuPopup align="start">
        <MenuItem
          disabled={!open && !count}
          onClick={() => {
            if (open) {
              sideWindow.close();
              return;
            }
            if (!sideWindow.open(scope))
              toast("Couldn't open a new window", "error");
          }}
        >
          <MenuIcon>
            <ArrowSquareOutIcon size={16} aria-hidden="true" />
          </MenuIcon>
          {open
            ? "Pop back into main window"
            : count
              ? `Pop out ${count} ${count === 1 ? "section" : "sections"}`
              : "Pick sections to pop out"}
        </MenuItem>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>In the side window</MenuGroupLabel>
          {sections.map((section) => (
            <MenuCheckboxItem
              key={section.key}
              checked={chosen.includes(section.key)}
              onCheckedChange={(checked) => {
                if (checked) {
                  sideWindowSections.add(scope, section.key);
                  return;
                }
                sideWindowSections.remove(scope, section.key);
                if (
                  sideWindow.shows(scope) &&
                  !sideWindowSections.snapshot(scope).length
                )
                  sideWindow.close();
              }}
            >
              {section.title}
            </MenuCheckboxItem>
          ))}
        </MenuGroup>
      </MenuPopup>
    </MenuRoot>
  );
}

/** Main's stand-in for the sections the open side window shows: one card naming them. */
export function SideWindowCard({
  session,
  scope,
}: {
  session: RelaySession;
  scope: string;
}) {
  const [open, setOpen] = useState(true);
  const preferences = useSyncExternalStore(
    session.sidebarPreferences.subscribe,
    session.sidebarPreferences.snapshot,
  );
  const chosen = useSyncExternalStore(sideWindowSections.subscribe, () =>
    sideWindowSections.snapshot(scope),
  );
  const windowOpen = useSyncExternalStore(sideWindow.subscribe, () =>
    sideWindow.shows(scope),
  );
  const sections = useMemo(
    () =>
      sidebarSections([], preferences.data).filter((section) =>
        chosen.includes(section.key),
      ),
    [preferences, chosen],
  );
  if (secondaryWindow || !windowOpen || !sections.length) return null;
  const focus = () => sideWindow.focus();
  return (
    <SidebarSection
      sectionKey="side-window"
      title="In side window"
      session={session}
      open={open}
      onToggle={setOpen}
      hideMoreActions
      headerActions={
        <IconButton
          size="compact"
          aria-label="Pop back into main window"
          title="Pop back into main window"
          icon={<ArrowsInIcon size={14} aria-hidden="true" />}
          onClick={() => sideWindow.close()}
        />
      }
    >
      {sections.map((section) => (
        <NavigationItem
          key={section.key}
          data-side-window-section={section.key}
          label={section.title}
          icon={
            section.key === "starred" ? (
              <SidebarStarIcon />
            ) : typeof section.icon === "string" ? (
              <SidebarGroupIcon icon={section.icon} session={session} />
            ) : (
              <ArrowSquareOutIcon size={14} aria-hidden="true" />
            )
          }
          onClick={focus}
        />
      ))}
    </SidebarSection>
  );
}
