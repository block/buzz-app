import {
  DndContext,
  PointerSensor,
  pointerWithin,
  useDndMonitor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  DotsThreeIcon,
  PinFilledIcon,
  PinIcon,
} from "../../shared/design-system/icons";
import { DropLine } from "../../shared/design-system/ui/DropLine";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import {
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuIcon,
  MenuItem,
  MenuPopup,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from "../../shared/design-system/ui/Menu";
import { ACTIVITY_PAGE } from "./activity-context";
import { ActivityNavigationIcon } from "./ActivityNavigation";
import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactElement,
} from "react";
import type {
  PagePreviewProps,
  RegisteredPage,
} from "../../features/pages/service";
import type { NavigationOpenOptions } from "../../features/navigation/controller";
import {
  ContributionBoundary,
  contributionKey,
} from "../../features/conversation/ContributionBoundary";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { PageIcon } from "./PageIcon";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { BestieUnreadBadge, usePagePresentation } from "./BestieNavigation";
import {
  PopoverPopup,
  PopoverRoot,
  PopoverTrigger,
} from "../../shared/design-system/ui/Popover";
import { EmptyBestieAvatar } from "../../bundled/bestie/EmptyBestieAvatar";

export function PageNavigation({
  pages,
  selected,
  onSelect,
  previews = false,
  showPinButtons = false,
  reorderOverflow,
  pinControls,
}: {
  pages: readonly RegisteredPage[];
  selected: string;
  onSelect(key: string, options?: Pick<NavigationOpenOptions, "focus">): void;
  /** Show inactive page previews in this navigation surface on hover-capable devices. */
  previews?: boolean;
  showPinButtons?: boolean;
  reorderOverflow?: ((ids: readonly string[]) => void) | undefined;
  pinControls?:
    | {
        order: readonly string[];
        reorder(ids: readonly string[]): void;
        change(id: string, pinned: boolean): void;
      }
    | undefined;
}) {
  const presentation = usePagePresentation();
  const hover = useHoverPointer();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );
  const [dragging, setDragging] = useState<string>();
  const [over, setOver] = useState<string>();
  const visiblePins = (pinControls?.order ?? []).filter((id) =>
    pages.some((page) => page.pluginId === id),
  );
  const pinnedIds = new Set(visiblePins);
  const overflowIds = reorderOverflow
    ? [...new Set(pages.map(({ pluginId }) => pluginId))].filter(
        (id) => !pinnedIds.has(id),
      )
    : [];
  const groupFor = (id: string) =>
    pinnedIds.has(id) ? visiblePins : overflowIds;
  const pluginFor = (id: string | number | undefined) =>
    pages.find(({ key }) => key === id)?.pluginId;
  const move = (from: string, to: string | undefined) => {
    const group = groupFor(from);
    const index = to === undefined ? -1 : group.indexOf(to);
    if (!pinControls || index < 0 || from === to || !group.includes(from))
      return;
    const next = group.filter((id) => id !== from);
    next.splice(index, 0, from);
    if (group === overflowIds) {
      reorderOverflow?.(next);
      return;
    }
    let visible = 0;
    pinControls.reorder(
      pinControls.order.map((id) =>
        pinnedIds.has(id) ? (next[visible++] ?? id) : id,
      ),
    );
  };
  const finishDrag = () => {
    setDragging(undefined);
    setOver(undefined);
  };
  const draggedPlugin = pluginFor(dragging);
  const previewed = (page: RegisteredPage) =>
    previews && hover && !dragging && page.key !== selected;
  const rows = pages.map((page) => {
    const { label, icon, image, avatar, placeholder } = presentation(page);
    const Badge = page.badge;
    const badge = Badge && (
      <ContributionBoundary key={contributionKey(page)} fallback={null}>
        <Badge />
      </ContributionBoundary>
    );
    const select = () => {
      onSelect(page.key);
      document.getElementById("main-content")?.focus({ preventScroll: true });
    };
    const pageIcon = placeholder ? (
      <EmptyBestieAvatar key={page.key} compact />
    ) : avatar ? (
      <Avatar
        key={page.key}
        src={avatar.src}
        alt=""
        fallback={label}
        shape={avatar.shape}
        size="compact"
      />
    ) : page.key === ACTIVITY_PAGE ? (
      <ActivityNavigationIcon key={page.key}>
        <PageIcon icon={icon} image={image} size={16} strokeWidth={2.5} />
      </ActivityNavigationIcon>
    ) : (
      <PageIcon
        key={page.key}
        icon={icon}
        image={image}
        size={16}
        strokeWidth={2.5}
      />
    );
    const item = (
      <NavigationItem
        key={page.key}
        onClick={select}
        selected={selected === page.key}
        label={label}
        variant="row"
        trailing={
          <>
            {badge}
            <BestieUnreadBadge pageKey={page.key} />
          </>
        }
        icon={<span className="shell-page-icon">{pageIcon}</span>}
      />
    );
    const preview = (trigger: typeof item) =>
      page.preview ? (
        <PagePreview
          key={page.key}
          page={page}
          preview={page.preview}
          label={label}
          enabled={previewed(page)}
        >
          {trigger}
        </PagePreview>
      ) : (
        trigger
      );
    if (!pinControls) return preview(item);
    const group = groupFor(page.pluginId);
    const index = group.indexOf(page.pluginId);
    const from = draggedPlugin ? group.indexOf(draggedPlugin) : -1;
    return (
      <PluginPageRow
        key={page.key}
        id={page.key}
        pluginId={page.pluginId}
        pinned={pinnedIds.has(page.pluginId)}
        reorderable={index >= 0}
        showPinButton={showPinButtons}
        label={label}
        edge={
          over === page.key && from >= 0 && from !== index && index >= 0
            ? from >= 0 && from < index
              ? "after"
              : "before"
            : undefined
        }
        moveUp={
          index > 0 ? () => move(page.pluginId, group[index - 1]) : undefined
        }
        moveDown={
          index >= 0 && index < group.length - 1
            ? () => move(page.pluginId, group[index + 1])
            : undefined
        }
        pinDisabled={pinnedIds.has(page.pluginId) && visiblePins.length === 1}
        togglePin={() =>
          pinControls.change(page.pluginId, !pinnedIds.has(page.pluginId))
        }
      >
        {(listeners) => preview(cloneElement(item, listeners))}
      </PluginPageRow>
    );
  });
  if (!pinControls) return rows;
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={(args) => {
        const from = pluginFor(args.active.id);
        if (!from) return [];
        const group = groupFor(from);
        const viewport = args.droppableContainers
          .find(({ id }) => id === args.active.id)
          ?.node.current?.closest("[data-sidebar-page-rows]")
          ?.getBoundingClientRect();
        const pointer = args.pointerCoordinates;
        // Scrolled rows stay mounted behind the Plugins header.
        const insideViewport =
          !viewport ||
          (pointer &&
            pointer.x >= viewport.left &&
            pointer.x <= viewport.right &&
            pointer.y >= viewport.top &&
            pointer.y <= viewport.bottom);
        return pointerWithin({
          ...args,
          droppableContainers: args.droppableContainers.filter(
            ({ id, node }) => {
              if (node.current?.inert) return false;
              if (!insideViewport) return false;
              const target = pluginFor(id);
              return !!target && groupFor(target) === group;
            },
          ),
        });
      }}
      accessibility={{ container: document.body }}
      onDragStart={({ active }) => {
        setDragging(String(active.id));
      }}
      onDragOver={({ over }) => {
        setOver(over ? String(over.id) : undefined);
      }}
      onDragCancel={finishDrag}
      onDragEnd={({ active, over }) => {
        const from = pluginFor(active.id);
        finishDrag();
        if (from) move(from, pluginFor(over?.id));
      }}
    >
      {rows}
    </DndContext>
  );
}

function PluginPageRow({
  id,
  pluginId,
  pinned,
  reorderable,
  showPinButton,
  label,
  edge,
  moveUp,
  moveDown,
  pinDisabled,
  togglePin,
  children,
}: {
  id: string;
  pluginId: string;
  pinned: boolean;
  reorderable: boolean;
  showPinButton: boolean;
  label: string;
  edge: "before" | "after" | undefined;
  moveUp: (() => void) | undefined;
  moveDown: (() => void) | undefined;
  pinDisabled: boolean;
  togglePin(): void;
  children(
    listeners: ReturnType<typeof useDraggable>["listeners"],
  ): ReactElement;
}) {
  const drag = useDraggable({ id, disabled: !reorderable });
  const { setNodeRef: setDropRef } = useDroppable({
    id,
    disabled: !reorderable,
  });
  const { setNodeRef: setDragRef } = drag;
  const rowRef = useCallback(
    (node: HTMLElement | null) => {
      setDragRef(node);
      setDropRef(node);
    },
    [setDragRef, setDropRef],
  );
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const pinButton = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const pressedMenuForDrag = useRef(false);
  const dragged = useRef(false);
  useDndMonitor({
    onDragStart: ({ active }) => {
      if (active.id === id) dragged.current = true;
    },
  });
  const actions = (
    <>
      <MenuItem
        disabled={pinDisabled}
        onClick={() => {
          const trigger = menuTrigger.current;
          const heading = trigger
            ?.closest("[data-sidebar-section]")
            ?.querySelector<HTMLElement>("summary");
          togglePin();
          setMenuOpen(false);
          if (pinned && trigger)
            requestAnimationFrame(() => {
              if (!trigger.isConnected || trigger.closest("[inert]"))
                (pinButton.current ?? heading)?.focus({ preventScroll: true });
            });
        }}
      >
        <MenuIcon>
          <PinIcon size={14} />
        </MenuIcon>
        {pinned ? "Unpin" : "Pin"}
      </MenuItem>
      {reorderable && (
        <>
          <MenuSeparator />
          <MenuItem disabled={!moveUp} onClick={moveUp}>
            <MenuIcon>
              <ArrowUpIcon size={14} />
            </MenuIcon>
            Move up
          </MenuItem>
          <MenuItem disabled={!moveDown} onClick={moveDown}>
            <MenuIcon>
              <ArrowDownIcon size={14} />
            </MenuIcon>
            Move down
          </MenuItem>
        </>
      )}
    </>
  );
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger
        ref={rowRef}
        className="shell-pinned-page"
        data-card-row=""
        data-plugin-id={pluginId}
        data-show-pin-button={showPinButton || undefined}
        data-two-pin-actions={(showPinButton && reorderable) || undefined}
        data-dragging={drag.isDragging || undefined}
        onPointerDownCapture={(event) => {
          if (
            event.target instanceof Node &&
            event.currentTarget.contains(event.target)
          ) {
            dragged.current = false;
          }
        }}
        onClickCapture={(event) => {
          // Escape can cancel the drag before the pointer is released.
          if (
            dragged.current &&
            event.detail !== 0 &&
            event.target instanceof Node &&
            event.currentTarget.contains(event.target)
          ) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {edge && <DropLine edge={edge} />}
        {children(reorderable ? drag.listeners : undefined)}
        {showPinButton && (
          <IconButton
            ref={pinButton}
            data-pin-actions=""
            data-pin-toggle=""
            disabled={pinDisabled}
            variant="bare"
            size="compact"
            aria-label={`${pinned ? "Unpin" : "Pin"} ${label}`}
            icon={pinned ? <PinFilledIcon size={15} /> : <PinIcon size={15} />}
            onClick={(event) => {
              const button = event.currentTarget;
              setMenuOpen(false);
              togglePin();
              // Moving between the pinned and unpinned rows can blur the button.
              if (event.detail === 0)
                requestAnimationFrame(() => {
                  if (
                    button.isConnected &&
                    document.activeElement === document.body
                  )
                    button.focus({ preventScroll: true });
                });
            }}
          />
        )}
        {(!showPinButton || reorderable) && (
          <MenuRoot
            open={menuOpen}
            triggerId={menuId}
            onOpenChange={(open, details) => {
              if (
                pressedMenuForDrag.current &&
                details.event.type === "mousedown"
              ) {
                // Let a pointer press become either a drag or a completed click.
                details.cancel();
                return;
              }
              setMenuOpen(open);
            }}
          >
            <MenuTrigger
              id={menuId}
              ref={menuTrigger}
              onPointerDown={(event) => {
                pressedMenuForDrag.current =
                  showPinButton &&
                  event.pointerType === "mouse" &&
                  event.button === 0;
                if (pressedMenuForDrag.current)
                  drag.listeners?.onPointerDown?.(event);
              }}
              onClick={(event) => {
                if (!pressedMenuForDrag.current || event.detail === 0) return;
                event.preventBaseUIHandler();
                setMenuOpen((open) => !open);
              }}
              render={(props) => (
                <IconButton
                  {...props}
                  data-pin-actions=""
                  variant="bare"
                  size="compact"
                  aria-label={`More actions for ${label}`}
                  icon={<DotsThreeIcon size={15} strokeWidth={2.5} />}
                />
              )}
            />
            <MenuPopup align="end" aria-label={`Actions for ${label}`}>
              {actions}
            </MenuPopup>
          </MenuRoot>
        )}
      </ContextMenuTrigger>
      <MenuPopup aria-label={`Actions for ${label}`}>{actions}</MenuPopup>
    </ContextMenuRoot>
  );
}

const hoverQuery = "(hover: hover) and (pointer: fine)";
function useHoverPointer() {
  const [hover, setHover] = useState(
    () => window.matchMedia?.(hoverQuery).matches ?? false,
  );
  useEffect(() => {
    const query = window.matchMedia?.(hoverQuery);
    if (!query) return;
    const update = () => setHover(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return hover;
}

/** The shell owns a preview's trigger, timing, placement and dismissal; the
 * page supplies only the content. */
function PagePreview({
  page,
  preview: Preview,
  label,
  enabled,
  children,
}: {
  page: RegisteredPage;
  preview: ComponentType<PagePreviewProps>;
  label: string;
  enabled: boolean;
  children: ReactElement<ComponentProps<"button">>;
}) {
  const [open, setOpen] = useState(false);
  // Previews stay below the window header, in the workspace that holds the row.
  const [boundary, setBoundary] = useState<Element | null>(null);
  const actions =
    useRef<
      NonNullable<ComponentProps<typeof PopoverRoot>["actionsRef"]>["current"]
    >(null);
  useEffect(() => {
    if (enabled) return;
    if (open && actions.current) {
      handoff.current = true;
      actions.current.close();
    } else setOpen(false);
  }, [enabled, open]);
  // Content that opens something hands focus to it; Base UI would otherwise
  // return focus to this row after closing.
  const handoff = useRef(false);
  const popup = useRef<HTMLDivElement>(null);
  const close = () => {
    handoff.current = true;
    if (actions.current) actions.current.close();
    else setOpen(false);
  };
  const trigger = (
    <PopoverTrigger
      openOnHover={enabled ? "preview" : false}
      data-popup-preview={enabled ? "" : undefined}
      render={cloneElement(children, {
        // The row's own name is visible, so no system hint repeats it.
        title: undefined,
        "aria-haspopup": enabled ? "dialog" : undefined,
        "aria-expanded": enabled ? open : undefined,
      })}
    />
  );
  return (
    <PopoverRoot
      modal={false}
      open={enabled && open}
      actionsRef={actions}
      onOpenChange={(next, details) => {
        // Hover only: pressing the row selects the page instead, and Base UI's
        // useClick would otherwise mark openEvent as "click" on a closed
        // controlled popover and block subsequent hover previews. Closing
        // through actionsRef also clears any pending hover-rest timer and
        // blocks mousemove reopening until the pointer leaves and re-enters.
        if (next && (!enabled || details.reason === "trigger-press")) {
          details.cancel();
          if (details.reason === "trigger-press") {
            handoff.current = true;
            actions.current?.close();
          }
          return;
        }
        if (next) {
          handoff.current = false;
          setBoundary(details.trigger?.closest(".shell-workspace") ?? null);
        } else if (details.reason === "trigger-press") {
          handoff.current = true;
        }
        setOpen(next);
      }}
    >
      {/* Marked transient, so a conversation's default focus is not held back. */}
      {trigger}
      <PopoverPopup
        size="wide"
        padding="list"
        side="right"
        align="start"
        // 6px beside the row's hover background, lifted so the line under the
        // preview's header meets the background's top edge. Offsets ignore the
        // open animation's transform.
        sideOffset={6}
        collisionBoundary={boundary ?? undefined}
        alignOffset={() => {
          const header = popup.current?.querySelector("header");
          return header ? 1 - header.offsetTop - header.offsetHeight : 0;
        }}
        ref={popup}
        aria-label={label}
        finalFocus={() => !handoff.current}
      >
        <ContributionBoundary key={contributionKey(page)} fallback={null}>
          <Preview close={close} />
        </ContributionBoundary>
      </PopoverPopup>
    </PopoverRoot>
  );
}
