import type { ChannelSummary } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import type { SidebarSortMode } from "../../features/relay/sidebar-sort";
import {
  ArrowsDownUpIcon,
  Filter2Icon,
  ListBulletsIcon,
  SquaresFourIcon,
} from "../../shared/design-system/icons";
import {
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuIcon,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuPopup,
  MenuSubmenuTrigger,
} from "../../shared/design-system/ui/Menu";
import { ChannelSidebarMenuItem } from "./ChannelSidebarMenuItem";
import styles from "./Channels.module.css";

export type SidebarViewSort = {
  value: SidebarSortMode;
  modes?: readonly { id: SidebarSortMode; label: string }[];
  change: (mode: SidebarSortMode) => void;
};

export type SidebarViewSortModifier = {
  id: string;
  label: string;
  on: boolean;
  set: (on: boolean) => void;
};

/** Preset windows for "active in the last N days". */
const SIDEBAR_FILTER_COUNTS: readonly number[] = [1, 5, 10, 20];
export const SIDEBAR_FILTER_DAYS = [1, 3, 7, 30] as const;

export type SidebarViewFilter = {
  /** Unreads: shows only conversations with unreads. */
  unreads?: boolean | undefined;
  /** Days a conversation must have been active within; undefined shows all. */
  days: number | undefined;
  disabled?: boolean | undefined;
  /** Saves the choice, Unreads or a window in days; a rejection means it
   * wasn't saved. */
  change: (days: number | "unreads" | undefined) => unknown;
  dismissError?: (() => void) | undefined;
};

/** Conversations the filter hides, so they can still be opened. */
export type SidebarViewHidden = {
  rows: readonly ChannelSummary[];
  selected?: string | undefined;
  session?: RelaySession | undefined;
  select: (channel: ChannelSummary) => void;
};

const daysLabel = (days: number) => `${days} ${days === 1 ? "day" : "days"}`;

/**
 * A card's view choices in its ••• menu: the Sort and Filter submenus, then
 * Layout at the top level since it doesn't sort.
 */
export function SidebarViewMenuItems({
  title,
  sort,
  unreadsFirst,
  sortModifiers,
  filter,
  rowLimit,
  hidden,
  customFilter,
  display,
}: {
  title: string;
  sort?: SidebarViewSort | undefined;
  unreadsFirst?: { on: boolean; set: (on: boolean) => void } | undefined;
  sortModifiers?: readonly SidebarViewSortModifier[] | undefined;
  filter?: SidebarViewFilter | undefined;
  rowLimit?:
    | {
        count: number | undefined;
        active: boolean;
        change(count?: number): Promise<void>;
      }
    | undefined;
  hidden?: SidebarViewHidden | undefined;
  /** Opens the custom window dialog. */
  customFilter?: (() => void) | undefined;
  display?:
    | { value: "list" | "icons"; set: (value: "list" | "icons") => void }
    | undefined;
}) {
  const hasSortToggles = !!unreadsFirst || !!sortModifiers?.length;
  if (!sort && !hasSortToggles && !filter && !rowLimit && !display) return null;
  const contentFiltered = !!filter?.unreads || filter?.days !== undefined;
  const preset =
    filter?.days === undefined ||
    (SIDEBAR_FILTER_DAYS as readonly number[]).includes(filter.days);
  const count =
    rowLimit?.active && !contentFiltered ? rowLimit.count : undefined;
  const customCount =
    count !== undefined && !SIDEBAR_FILTER_COUNTS.includes(count)
      ? count
      : undefined;
  const filterValue = filter?.unreads
    ? "unreads"
    : filter?.days !== undefined
      ? preset
        ? String(filter.days)
        : "custom"
      : customCount !== undefined
        ? "custom"
        : count !== undefined
          ? `count:${count}`
          : "all";
  return (
    <>
      {(sort || hasSortToggles) && (
        <MenuSubmenu>
          <MenuSubmenuTrigger>
            <MenuIcon>
              <ArrowsDownUpIcon size={14} />
            </MenuIcon>
            Sort
          </MenuSubmenuTrigger>
          <MenuSubmenuPopup aria-label={`Sort ${title}`} finalFocus={false}>
            {sort && (
              <MenuRadioGroup
                value={sort.value}
                onValueChange={(mode) => sort.change(mode as SidebarSortMode)}
              >
                <MenuRadioItem value="recent" selection="highlight">
                  Recent
                </MenuRadioItem>
                <MenuRadioItem value="alpha" selection="highlight">
                  A–Z
                </MenuRadioItem>
                {/* Only when a plugin contributes its own order. */}
                {sort.modes?.map((mode) => (
                  <MenuRadioItem
                    key={mode.id}
                    value={mode.id}
                    selection="highlight"
                  >
                    {mode.label}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            )}
            {sort && hasSortToggles && <MenuSeparator />}
            {unreadsFirst && (
              <MenuCheckboxItem
                checked={unreadsFirst.on}
                onCheckedChange={unreadsFirst.set}
              >
                Unreads first
              </MenuCheckboxItem>
            )}
            {sortModifiers?.map((modifier) => (
              <MenuCheckboxItem
                key={modifier.id}
                checked={modifier.on}
                onCheckedChange={(on) => modifier.set(on)}
              >
                {modifier.label}
              </MenuCheckboxItem>
            ))}
          </MenuSubmenuPopup>
        </MenuSubmenu>
      )}
      {(filter || rowLimit) && (
        <MenuSubmenu>
          <MenuSubmenuTrigger>
            <MenuIcon>
              <Filter2Icon size={14} />
            </MenuIcon>
            Filter
          </MenuSubmenuTrigger>
          <MenuSubmenuPopup
            aria-label={`Filter ${title}`}
            finalFocus={false}
            size={rowLimit && filter ? "wide" : "default"}
          >
            <MenuRadioGroup
              className={
                rowLimit && filter ? styles.workspaceFilterColumns : undefined
              }
              value={filterValue}
              onValueChange={(value) => {
                // Custom opens its dialog from the item's click instead.
                if (value === "custom") return;
                if (
                  rowLimit &&
                  (value === "all" || value.startsWith("count:"))
                ) {
                  const count =
                    value === "all"
                      ? undefined
                      : Number(value.slice("count:".length));
                  void rowLimit.change(count).catch(() => {});
                  return;
                }
                void Promise.resolve(
                  filter?.change(
                    value === "all"
                      ? undefined
                      : value === "unreads"
                        ? "unreads"
                        : Number(value),
                  ),
                ).catch(() => {});
              }}
            >
              <MenuRadioItem
                value="all"
                selection="highlight"
                disabled={filter?.disabled && (!rowLimit || contentFiltered)}
              >
                All
              </MenuRadioItem>
              <div>
                {rowLimit &&
                  SIDEBAR_FILTER_COUNTS.map((count) => (
                    <MenuRadioItem
                      key={count}
                      value={`count:${count}`}
                      selection="highlight"
                      disabled={filter?.disabled && contentFiltered}
                    >
                      {count} {count === 1 ? "item" : "items"}
                    </MenuRadioItem>
                  ))}
                {!rowLimit && (
                  <MenuRadioItem
                    value="unreads"
                    selection="highlight"
                    disabled={filter?.disabled}
                  >
                    Unreads
                  </MenuRadioItem>
                )}
              </div>
              {filter && (
                <div>
                  {SIDEBAR_FILTER_DAYS.map((days) => (
                    <MenuRadioItem
                      key={days}
                      value={String(days)}
                      selection="highlight"
                      disabled={filter?.disabled}
                    >
                      {daysLabel(days)}
                    </MenuRadioItem>
                  ))}
                </div>
              )}
              {customFilter && (
                <MenuRadioItem
                  value="custom"
                  selection="highlight"
                  disabled={filter?.disabled}
                  onClick={customFilter}
                >
                  {customCount !== undefined
                    ? `Custom (${customCount} items)`
                    : !preset && filter?.days !== undefined
                      ? `Custom (${daysLabel(filter.days)})`
                      : "Custom…"}
                </MenuRadioItem>
              )}
            </MenuRadioGroup>
            {filter && contentFiltered && hidden && hidden.rows.length > 0 && (
              <>
                <MenuSeparator />
                <MenuGroup>
                  <MenuGroupLabel emphasis="quiet">
                    {filter.unreads || filter.days === undefined
                      ? "No unread messages"
                      : `No activity in the last ${daysLabel(filter.days)}`}
                  </MenuGroupLabel>
                  {hidden.rows.map((channel) =>
                    hidden.session ? (
                      <ChannelSidebarMenuItem
                        key={channel.id}
                        channel={channel}
                        session={hidden.session}
                        selected={hidden.selected === channel.id}
                        onSelect={() => hidden.select(channel)}
                      />
                    ) : (
                      <MenuItem
                        key={channel.id}
                        aria-current={
                          hidden.selected === channel.id ? "page" : undefined
                        }
                        onClick={() => hidden.select(channel)}
                      >
                        {channel.name}
                      </MenuItem>
                    ),
                  )}
                </MenuGroup>
              </>
            )}
          </MenuSubmenuPopup>
        </MenuSubmenu>
      )}
      {display && (
        <>
          {(sort || hasSortToggles || filter || rowLimit) && <MenuSeparator />}
          <MenuGroup>
            <MenuGroupLabel emphasis="quiet">Layout</MenuGroupLabel>
            <MenuRadioGroup
              value={display.value}
              onValueChange={(value) =>
                display.set(value === "icons" ? "icons" : "list")
              }
            >
              <MenuRadioItem value="list" selection="highlight">
                <MenuIcon>
                  <ListBulletsIcon size={14} />
                </MenuIcon>
                List
              </MenuRadioItem>
              <MenuRadioItem value="icons" selection="highlight">
                <MenuIcon>
                  <SquaresFourIcon size={14} />
                </MenuIcon>
                Icons
              </MenuRadioItem>
            </MenuRadioGroup>
          </MenuGroup>
        </>
      )}
    </>
  );
}
