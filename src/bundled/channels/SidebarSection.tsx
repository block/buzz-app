import { SIDEBAR_PAGES_SECTION } from "../../features/relay/sidebar-preferences";
import { PluginsSidebarContext } from "../../features/sidebar/plugin-sidebar";
import {
  SidebarViewMenuItems,
  type SidebarViewFilter,
  type SidebarViewSort,
  type SidebarViewSortModifier,
} from "./SidebarViewMenus";
import type { ChannelSummary } from "../../features/relay/contracts";
import { SidebarActiveDialog } from "./SidebarActiveDialog";
import { FadingLabel } from "./FadingLabel";
import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type DOMAttributes,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import {
  MenuIcon,
  MenuItem,
  MenuPopup,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from "../../shared/design-system/ui/Menu";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CaretDownIcon,
  DotsThreeIcon,
  GearIcon,
  PlusIcon,
  TrashIcon,
} from "../../shared/design-system/icons";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { Input } from "../../shared/design-system/ui/Input";
import { NavigationSectionHeading } from "../../shared/design-system/ui/NavigationSection";
import type { RelaySession } from "../../features/relay/session";
import { SidebarGroupIcon } from "./SidebarGroupIcon";
import { SidebarStarIcon } from "./SidebarStarIcon";
import {
  DEFAULT_CARD_SIZE,
  FULL_CARD_SIZE,
  SidebarCardResize,
  useSidebarCardSize,
} from "./SidebarCardResize";
import {
  SidebarCardDisplayContext,
  useSidebarCardDisplay,
} from "./SidebarCardDisplay";
import {
  setSidebarUnreadsFirst,
  useSidebarUnreadsFirst,
} from "./SidebarUnreadsFirst";
import { SidebarCardFrame } from "./SidebarCardFrame";
import { SidebarSectionSubnav, useSidebarSubnav } from "./SidebarSectionSubnav";
import styles from "./Channels.module.css";

type SidebarSectionProps = {
  sectionKey: string;
  title: string;
  icon?: ReactNode;
  session?: RelaySession | undefined;
  open: boolean;
  onToggle: (open: boolean) => void;
  headerActions?: ReactNode;
  headerNotice?: ReactNode;
  onRemove?: (() => unknown) | undefined;
  menuActions?:
    | ((
        dismiss: () => void,
        trigger: RefObject<HTMLButtonElement | null>,
      ) => ReactNode)
    | undefined;
  hideMoreActions?: boolean;
  /** Keep the disclosure affordance visible instead of revealing it on hover. */
  channelCount?: number | undefined;
  removalFocus?: (() => HTMLElement | null | undefined) | undefined;
  /** Where a card remembers the height its grip was left at; omit to fit. */
  heightScope?: string | undefined;
  /** Offer showing the card's rows as identity tiles instead of names. */
  iconView?: boolean;
  createChannel?:
    | { available: boolean; open: (trigger: HTMLButtonElement) => void }
    | undefined;
  newMessage?: (() => void) | undefined;
  createSection?:
    | { available: boolean; open: (trigger: HTMLButtonElement) => void }
    | undefined;
  sort?: SidebarViewSort | undefined;
  sortModifiers?: readonly SidebarViewSortModifier[] | undefined;
  /** Showing only conversations active within a window. */
  filter?: SidebarViewFilter | undefined;
  /** Conversations the filter hides, listed in its submenu to open. */
  hiddenChannels?:
    | {
        rows: readonly ChannelSummary[];
        selected?: string | undefined;
        select: (id: string) => void;
      }
    | undefined;
  dropRef?: Ref<HTMLDivElement> | undefined;
  dropTarget?: boolean;
  /** Where a dragged group would land relative to this one. */
  dropEdge?: "before" | "after" | undefined;
  dragHandle?:
    | {
        ref: Ref<HTMLElement>;
        listeners?: DOMAttributes<HTMLElement> | undefined;
      }
    | undefined;
  dragging?: boolean;
  /**
   * Renaming the card in place: double-click its header to start. A card that
   * can be renamed waits a beat before a click collapses it, so the clicks of
   * a double-click leave it where it is.
   */
  rename?:
    | {
        editing: boolean;
        start(): void;
        save(name: string, openedWith: string): Promise<unknown>;
        /** `focus` when the edit ended with focus still in it. */
        stop(focus: boolean): void;
      }
    | undefined;
  /** Single-pointer and keyboard reordering; an absent direction is disabled. */
  move?:
    | { up?: (() => void) | undefined; down?: (() => void) | undefined }
    | undefined;
  children: ReactNode | ((full: boolean) => ReactNode);
};

export function SidebarSection(props: SidebarSectionProps) {
  return props.heightScope ? (
    <SizedSidebarSection {...props} heightScope={props.heightScope} />
  ) : (
    <SidebarSectionView {...props} />
  );
}

function SizedSidebarSection(
  props: SidebarSectionProps & { heightScope: string },
) {
  const sizing = useSidebarCardSize(props.heightScope, props.sectionKey, {
    defaultFull: props.sectionKey === SIDEBAR_PAGES_SECTION,
  });
  return <SidebarSectionView {...props} sizing={sizing} />;
}

function SidebarSectionView({
  sectionKey,
  title,
  icon,
  session,
  open,
  onToggle,
  headerActions,
  headerNotice,
  hideMoreActions = false,
  createChannel,
  createSection,
  newMessage,
  sort,
  sortModifiers,
  filter,
  hiddenChannels,
  dropRef,
  dropTarget = false,
  dropEdge,
  dragHandle,
  dragging = false,
  move,
  onRemove,
  menuActions,
  channelCount,
  removalFocus,
  heightScope,
  iconView = false,
  rename,
  children,
  sizing,
}: SidebarSectionProps & {
  sizing?: ReturnType<typeof useSidebarCardSize>;
}) {
  const id = useId();
  const cancelRemove = useRef<HTMLButtonElement>(null);
  const actionsTrigger = useRef<HTMLButtonElement>(null);
  const closedWithPointerToggle = useRef(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [customFilterOpen, setCustomFilterOpen] = useState(false);
  const [display, setDisplay] = useSidebarCardDisplay(
    iconView ? heightScope : undefined,
    sectionKey,
  );
  const isPluginsSection = sectionKey === SIDEBAR_PAGES_SECTION;
  const conversationScope = isPluginsSection ? undefined : heightScope;
  const unreadsFirst = useSidebarUnreadsFirst(conversationScope)(sectionKey);
  // The menu unmounts while hidden, so it must not reopen when shown again.
  const unreadsFirstChoice = conversationScope
    ? {
        on: unreadsFirst,
        set: (on: boolean) =>
          setSidebarUnreadsFirst(conversationScope, sectionKey, on),
      }
    : undefined;
  const displayChoice =
    iconView && heightScope ? { value: display, set: setDisplay } : undefined;
  // View choices stay reachable when the card's own actions are hidden.
  const subnav = useSidebarSubnav();
  const inSubnav = subnav?.card === sectionKey;
  const plugins = useContext(PluginsSidebarContext);
  const pinRange = isPluginsSection ? plugins.pinRange : undefined;
  const pluginFilter = !!pinRange?.total && !inSubnav;
  const viewChoices = !!(
    sort ||
    unreadsFirstChoice ||
    sortModifiers?.length ||
    filter ||
    displayChoice ||
    pluginFilter
  );
  const managePlugins = isPluginsSection ? plugins.manage : undefined;
  const showMenu = !hideMoreActions || viewChoices || !!managePlugins;
  if (!showMenu && menuOpen) setMenuOpen(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const pendingToggle = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(pendingToggle.current), []);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const canRemove = !!onRemove && sectionKey.startsWith("group:");
  const remove = async () => {
    if (!onRemove || removing) return;
    setRemoving(true);
    setRemoveError("");
    try {
      await onRemove();
      setRemoveOpen(false);
    } catch (error) {
      setRemoveError(error instanceof Error ? error.message : String(error));
    } finally {
      setRemoving(false);
    }
  };
  const rows = typeof children === "function" ? children(inSubnav) : children;
  const workspace = sectionKey.startsWith("group:");
  const filteredCount = workspace ? (hiddenChannels?.rows.length ?? 0) : 0;
  const filterActive =
    workspace && (!!filter?.unreads || filter?.days !== undefined);
  const rowLimit =
    pluginFilter && pinRange
      ? {
          count: pinRange.count,
          active: pinRange.count < pinRange.total,
          change: async (count?: number) => pinRange.resizeCount(count),
        }
      : workspace && filter && sizing
        ? (() => {
            const [size, resize] = sizing;
            const total = channelCount ?? 0;
            const savedLimit = size !== FULL_CARD_SIZE ? size : undefined;
            const active =
              size !== FULL_CARD_SIZE &&
              (size !== undefined || total > DEFAULT_CARD_SIZE);
            return {
              count: savedLimit ?? (active ? DEFAULT_CARD_SIZE : undefined),
              active,
              change: async (next?: number) => {
                // A row count is a device setting. Clear the shared content filter
                // with its existing All value before applying the local limit.
                if (filterActive) await filter.change(undefined);
                resize(next ?? FULL_CARD_SIZE);
              },
            };
          })()
        : undefined;
  const moveCard = isPluginsSection && inSubnav ? undefined : move;
  const titleLabel = (
    <span className={styles.sectionLabel}>
      {sectionKey === "starred" ? (
        <SidebarStarIcon />
      ) : typeof icon === "string" && session ? (
        <SidebarGroupIcon icon={icon} session={session} />
      ) : (
        icon
      )}
      <FadingLabel className={styles.sectionTitle}>{title}</FadingLabel>
    </span>
  );
  const nameEditor = rename?.editing && (
    <SectionNameEditor title={title} save={rename.save} stop={rename.stop} />
  );
  const headingActions = (
    <>
      {showMenu && (
        <MenuRoot
          open={menuOpen}
          onOpenChange={(next, { reason, event }) => {
            closedWithPointerToggle.current =
              !next &&
              !inSubnav &&
              reason === "trigger-press" &&
              event instanceof MouseEvent &&
              event.detail > 0 &&
              window.matchMedia("(hover: hover)").matches;
            if (closedWithPointerToggle.current) {
              // The closing press would otherwise focus the hover-only button.
              event.preventDefault();
              actionsTrigger.current?.blur();
            }
            setMenuOpen(next);
          }}
        >
          <MenuTrigger
            ref={actionsTrigger}
            render={(props) => (
              <IconButton
                {...props}
                size="compact"
                aria-label={`More actions for ${title}`}
                icon={<DotsThreeIcon strokeWidth={2.5} size={15} />}
              />
            )}
          />
          <MenuPopup
            side={workspace || isPluginsSection ? "right" : "bottom"}
            align={workspace || isPluginsSection ? "start" : "end"}
            aria-label={`More actions for ${title}`}
            finalFocus={() => !closedWithPointerToggle.current}
          >
            <SidebarViewMenuItems
              title={title}
              sort={sort}
              unreadsFirst={unreadsFirstChoice}
              sortModifiers={sortModifiers}
              filter={filter}
              rowLimit={rowLimit}
              hidden={
                !workspace && hiddenChannels
                  ? {
                      rows: hiddenChannels.rows,
                      selected: hiddenChannels.selected,
                      session,
                      select: (channel) => {
                        if (channel.channelType !== "solo") onToggle(true);
                        hiddenChannels.select(channel.id);
                        setMenuOpen(false);
                      },
                    }
                  : undefined
              }
              customFilter={() => {
                setMenuOpen(false);
                setCustomFilterOpen(true);
              }}
              display={displayChoice}
            />
            {managePlugins && (
              <MenuItem onClick={managePlugins}>
                <MenuIcon>
                  <GearIcon size={14} />
                </MenuIcon>
                Manage plugins
              </MenuItem>
            )}
            {managePlugins && !hideMoreActions && moveCard && <MenuSeparator />}
            {viewChoices &&
              !hideMoreActions &&
              (createSection || moveCard || menuActions) && <MenuSeparator />}
            {!hideMoreActions && createSection && (
              <MenuItem
                disabled={!createSection.available}
                onClick={() => {
                  setMenuOpen(false);
                  if (actionsTrigger.current)
                    createSection.open(actionsTrigger.current);
                }}
              >
                <MenuIcon>
                  <PlusIcon size={14} />
                </MenuIcon>
                Create workspace
              </MenuItem>
            )}
            {!hideMoreActions && moveCard && (
              <>
                <MenuItem
                  disabled={!moveCard.up}
                  onClick={() => {
                    moveCard.up?.();
                    setMenuOpen(false);
                  }}
                >
                  <MenuIcon>
                    <ArrowUpIcon size={14} />
                  </MenuIcon>
                  Move up
                </MenuItem>
                <MenuItem
                  disabled={!moveCard.down}
                  onClick={() => {
                    moveCard.down?.();
                    setMenuOpen(false);
                  }}
                >
                  <MenuIcon>
                    <ArrowDownIcon size={14} />
                  </MenuIcon>
                  Move down
                </MenuItem>
              </>
            )}
            {!hideMoreActions &&
              menuActions?.(() => setMenuOpen(false), actionsTrigger)}

            {!hideMoreActions && canRemove && (
              <>
                <MenuSeparator />
                <MenuItem
                  tone="danger"
                  onClick={() => {
                    setRemoveError("");
                    setMenuOpen(false);
                    setRemoveOpen(true);
                  }}
                >
                  <MenuIcon>
                    <TrashIcon size={14} />
                  </MenuIcon>
                  Remove workspace
                </MenuItem>
              </>
            )}
          </MenuPopup>
        </MenuRoot>
      )}
      {headerActions}
      {newMessage && (
        <IconButton
          hint="familiar"
          size="compact"
          aria-label="New message"
          title="New message"
          onClick={newMessage}
          icon={<PlusIcon strokeWidth={2.5} size={15} />}
        />
      )}
      {customFilterOpen && (filter || rowLimit) && (
        <SidebarActiveDialog
          seconds={filter?.days === undefined ? undefined : filter.days * 86400}
          itemLimit={
            rowLimit && {
              count: rowLimit.count,
              startWithDays: filter?.days !== undefined,
              apply: async (count) => {
                try {
                  await rowLimit.change(count);
                } catch (cause) {
                  filter?.dismissError?.();
                  throw cause;
                }
              },
            }
          }
          apply={
            filter &&
            (async (seconds) => {
              try {
                await filter.change(seconds / 86400);
              } catch (cause) {
                // The dialog shows the failure; drop the card notice
                // behind it so the error isn't shown twice.
                filter?.dismissError?.();
                throw cause;
              }
            })
          }
          close={() => {
            filter?.dismissError?.();
            setCustomFilterOpen(false);
          }}
          finalFocus={actionsTrigger}
        />
      )}
      {canRemove && (
        <Dialog
          size="compact"
          open={removeOpen}
          onOpenChange={setRemoveOpen}
          dismissOnOutsideClick
          preventClose={removing}
          initialFocus={cancelRemove}
          finalFocus={() =>
            actionsTrigger.current?.isConnected
              ? actionsTrigger.current
              : (removalFocus?.() ?? false)
          }
          title={`Remove ${title}?`}
          description={`${channelCount === undefined ? "Assigned conversations" : `${channelCount} ${channelCount === 1 ? "conversation" : "conversations"}`} will return to their default sections.`}
          actions={
            <>
              <Button
                ref={cancelRemove}
                type="button"
                disabled={removing}
                onClick={() => setRemoveOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                loading={removing}
                onClick={() => void remove()}
              >
                Remove workspace
              </Button>
            </>
          }
        >
          {removeError && <p role="alert">{removeError}</p>}
          {removing && (
            <p role="status" className="sr-only">
              Removing section and waiting for confirmation…
            </p>
          )}
        </Dialog>
      )}
      {createChannel && (
        <IconButton
          size="compact"
          aria-label="Create channel"
          title={
            createChannel.available
              ? "Create channel"
              : "Channel creation unavailable"
          }
          disabled={!createChannel.available}
          onClick={(event) => createChannel.open(event.currentTarget)}
          icon={<PlusIcon strokeWidth={2.5} size={15} />}
        />
      )}
    </>
  );
  return (
    <SidebarCardFrame
      sectionKey={sectionKey}
      dropRef={dropRef}
      dropTarget={dropTarget}
      dropEdge={dropEdge}
      dragging={dragging}
      menuOpen={menuOpen && !inSubnav}
    >
      <NavigationSectionHeading
        disclosure
        revealActions
        actions={inSubnav ? undefined : headingActions}
      >
        {nameEditor && !inSubnav ? (
          nameEditor
        ) : (
          <details open={open}>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: summary has native keyboard activation. */}
            <summary
              ref={dragHandle?.ref}
              tabIndex={0}
              {...dragHandle?.listeners}
              aria-label={title}
              aria-controls={id}
              onClick={(event) => {
                event.preventDefault();
                clearTimeout(pendingToggle.current);
                // Keyboard activation has no click count and toggles at once.
                if (!rename || event.detail === 0) onToggle(!open);
                else if (event.detail === 1)
                  pendingToggle.current = setTimeout(
                    () => onToggle(!open),
                    DOUBLE_CLICK_MS,
                  );
              }}
              onDoubleClick={
                rename &&
                ((event) => {
                  event.preventDefault();
                  clearTimeout(pendingToggle.current);
                  rename.start();
                })
              }
            >
              {titleLabel}
              <span
                className={`${styles.sidebarIcon} ${styles.sectionChevron}`}
                data-navigation-reveal=""
              >
                <CaretDownIcon strokeWidth={2.5} size={15} />
              </span>
            </summary>
          </details>
        )}
      </NavigationSectionHeading>
      {headerNotice}
      <div
        id={id}
        className={styles.sectionContent}
        inert={!open}
        hidden={!open}
      >
        {display === "icons" ? (
          // Tiles keep the list's size, rounded up to fill their last row.
          <div className={styles.cardTiles} data-card-display="icons">
            <SidebarCardDisplayContext.Provider value="icons">
              {sizing ? (
                <ResizableRows
                  sizing={sizing}
                  card={sectionKey}
                  label={title}
                  filteredCount={filteredCount}
                  workspace={workspace}
                  filterActive={filterActive}
                >
                  {rows}
                </ResizableRows>
              ) : (
                rows
              )}
            </SidebarCardDisplayContext.Provider>
          </div>
        ) : sizing ? (
          <ResizableRows
            sizing={sizing}
            card={sectionKey}
            label={title}
            filteredCount={filteredCount}
            workspace={workspace}
            filterActive={filterActive}
            hasOverflow={isPluginsSection && plugins.hasOverflow}
            pinRange={isPluginsSection ? plugins.pinRange : undefined}
            itemLabel={isPluginsSection ? "plugin pages" : undefined}
          >
            {rows}
          </ResizableRows>
        ) : (
          <div>{rows}</div>
        )}
      </div>
      {heightScope && open && (
        <SidebarSectionSubnav
          card={sectionKey}
          title={title}
          label={titleLabel}
          actions={inSubnav ? headingActions : undefined}
          editor={inSubnav ? nameEditor : undefined}
        >
          {isPluginsSection ? (
            plugins.fullList
          ) : display === "icons" ? (
            <div className={styles.cardTiles} data-card-display="icons">
              <SidebarCardDisplayContext.Provider value="icons">
                {rows}
              </SidebarCardDisplayContext.Provider>
            </div>
          ) : (
            rows
          )}
        </SidebarSectionSubnav>
      )}
    </SidebarCardFrame>
  );
}

function ResizableRows({
  sizing,
  card,
  label,
  filteredCount,
  workspace,
  filterActive,
  hasOverflow,
  pinRange,
  itemLabel,
  children,
}: {
  sizing: ReturnType<typeof useSidebarCardSize>;
  card: string;
  label: string;
  filteredCount: number;
  workspace: boolean;
  filterActive: boolean;
  hasOverflow?: boolean | undefined;
  pinRange?: { size: number; resize: (size: number) => void } | undefined;
  itemLabel?: string | undefined;
  children: ReactNode;
}) {
  const [size, resize, toggle, tidy] = sizing;
  const subnav = useSidebarSubnav();
  return (
    <SidebarCardResize
      label={label}
      filteredCount={filteredCount}
      size={pinRange?.size ?? (filterActive ? FULL_CARD_SIZE : size)}
      workspace={workspace}
      hideGrip={filterActive}
      onResize={pinRange?.resize ?? resize}
      onToggle={
        pinRange
          ? () =>
              pinRange.resize(
                pinRange.size > 0 && !hasOverflow ? 1 : FULL_CARD_SIZE,
              )
          : toggle
      }
      tidy={filterActive || pinRange ? undefined : tidy}
      hasOverflow={hasOverflow}
      resizePins={!!pinRange}
      itemLabel={itemLabel}
      onSeeMore={subnav && ((opener) => subnav.show(card, opener))}
      away={subnav?.card === card}
    >
      {children}
    </SidebarCardResize>
  );
}

/** How long a click on a renamable header waits for a second click. */
const DOUBLE_CLICK_MS = 220;

/**
 * The card's name, edited in place. Enter or leaving the field saves a
 * changed name; Escape keeps the old one. A failed save stays open with the
 * reason, so nothing typed is lost.
 */
function SectionNameEditor({
  title,
  save,
  stop,
}: {
  title: string;
  save(name: string, openedWith: string): Promise<unknown>;
  stop(focus: boolean): void;
}) {
  const form = useRef<HTMLFormElement>(null);
  // The title this edit started from: a rename from another device while it
  // is open must not count as a change here, nor be overwritten unawares.
  const [openedWith] = useState(title);
  // The edit's own stop, so a late save closes only this edit.
  const [stopThis] = useState(() => stop);
  const [name, setName] = useState(title);
  const [error, setError] = useState("");
  const saving = useRef(false);
  // Escape or a save ends the edit; the blur that follows must not save again.
  const done = useRef(false);
  const owns = () => !!form.current?.contains(document.activeElement);
  // `owned`: the edit held focus when it ended, or when its save began and
  // focus was only lost (to the page body) while saving, not moved elsewhere.
  const end = (owned = owns()) => {
    done.current = true;
    stopThis(owned);
  };
  const finish = async (keep: boolean) => {
    const next = name.trim();
    if (saving.current || done.current) return;
    if (!keep || !next || next === openedWith) return end();
    saving.current = true;
    setError("");
    const owned = owns();
    try {
      await save(next, openedWith);
      end(
        owns() ||
          (owned &&
            (!document.activeElement ||
              document.activeElement === document.body)),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      saving.current = false;
    }
  };
  return (
    <form
      ref={form}
      className={styles.sectionNameEditor}
      aria-label={`Rename ${title}`}
      onSubmit={(event) => {
        event.preventDefault();
        void finish(true);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          void finish(false);
        }
      }}
    >
      <Field
        label="Workspace name"
        labelVisibility="hidden"
        error={error || undefined}
      >
        <Input
          controlSize="sm"
          value={name}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.currentTarget.value)}
          onBlur={() => void finish(true)}
        />
      </Field>
    </form>
  );
}
