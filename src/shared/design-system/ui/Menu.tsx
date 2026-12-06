import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { CheckIcon, CaretRightIcon } from "../icons/index";
import { useFinalFocusUnlessMoved } from "./finalFocus";
import { hoverOpenTiming, type HoverOpen } from "./hoverIntent";
import {
  createContext,
  useContext,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  fn,
  oneOf,
  pluginProps,
  records,
  str,
  validator,
} from "../plugin-props";

// null is an ordinary menu; a boolean is a context menu's visible lifetime.
const ContextMenuPresence = createContext<boolean | null>(null);

export type MenuHandle<Payload = unknown> = BaseMenu.Handle<Payload>;
/** Connects one MenuRoot to detached MenuTriggers, such as a list's rows. */
export const createMenuHandle = BaseMenu.createHandle;

export function MenuRoot<Payload>(props: BaseMenu.Root.Props<Payload>) {
  return (
    <ContextMenuPresence value={null}>
      <BaseMenu.Root {...props} />
    </ContextMenuPresence>
  );
}

type MenuTriggerProps<Payload> = Omit<
  BaseMenu.Trigger.Props<Payload>,
  "openOnHover" | "delay" | "closeDelay"
> & {
  /** Opening on hover takes its timing from a DESIGN.md "Hover timing" bucket. */
  openOnHover?: HoverOpen | false | undefined;
};

export function MenuTrigger<Payload>({
  openOnHover,
  ...props
}: MenuTriggerProps<Payload>) {
  return (
    <BaseMenu.Trigger
      {...props}
      {...(openOnHover && {
        openOnHover: true,
        ...hoverOpenTiming[openOnHover],
      })}
    />
  );
}

export function ContextMenuRoot({
  open,
  defaultOpen,
  onOpenChange,
  onOpenChangeComplete,
  ...props
}: ComponentProps<typeof BaseContextMenu.Root>) {
  const [present, setPresent] = useState(open ?? defaultOpen ?? false);
  // Controlled opens can come from the keyboard without a trigger event.
  if (open && !present) setPresent(true);
  return (
    <ContextMenuPresence value={present}>
      <BaseContextMenu.Root
        {...props}
        open={open}
        defaultOpen={defaultOpen}
        onOpenChange={(next, details) => {
          onOpenChange?.(next, details);
          if (next && open === undefined && !details.isCanceled)
            setPresent(true);
        }}
        onOpenChangeComplete={(next) => {
          if (!next) setPresent(false);
          onOpenChangeComplete?.(next);
        }}
      />
    </ContextMenuPresence>
  );
}

export function ContextMenuTrigger(
  props: ComponentProps<typeof BaseContextMenu.Trigger>,
) {
  const present = useContext(ContextMenuPresence);
  return (
    <BaseContextMenu.Trigger
      {...props}
      data-context-menu-present={present || undefined}
    />
  );
}
export const MenuGroup = BaseMenu.Group;
export const MenuRadioGroup = BaseMenu.RadioGroup;

export type MenuPosition = Pick<
  ComponentProps<typeof BaseMenu.Positioner>,
  | "align"
  | "alignOffset"
  | "anchor"
  | "collisionPadding"
  | "collisionAvoidance"
  | "side"
  | "sideOffset"
  | "sticky"
>;

type PopupProps = Omit<ComponentProps<typeof BaseMenu.Popup>, "className"> &
  MenuPosition & {
    children: ReactNode;
    /** Compact is for short action lists; larger choices retain panel corners. */
    size?: "compact" | "default" | "wide";
    /** Show context actions immediately when opened without a context trigger. */
    contextActions?: boolean;
  };

function PositionedPopup({
  align = "start",
  alignOffset,
  anchor,
  children,
  collisionAvoidance,
  collisionPadding = 8,
  contextActions,
  size = "default",
  side = "bottom",
  sideOffset = 4,
  sticky,
  finalFocus,
  ref,
  ...props
}: PopupProps) {
  const focus = useFinalFocusUnlessMoved(finalFocus, ref);
  const contextMenu = useContext(ContextMenuPresence) !== null;
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        className="buzz-menu-positioner"
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        collisionAvoidance={collisionAvoidance}
        collisionPadding={collisionPadding}
        side={side}
        sideOffset={sideOffset}
        sticky={sticky}
      >
        <BaseMenu.Popup
          {...props}
          ref={focus.ref}
          finalFocus={focus.finalFocus}
          data-buzz-ui=""
          data-size={size}
          data-context-menu={contextMenu || contextActions || undefined}
          className="buzz-menu-popup text-body-sm"
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

/** An anchored action menu with collision handling and shared floating-surface styling. */
export function MenuPopup(props: PopupProps) {
  return <PositionedPopup {...props} />;
}

export function MenuSubmenu(
  props: ComponentProps<typeof BaseMenu.SubmenuRoot>,
) {
  return (
    <ContextMenuPresence value={null}>
      <BaseMenu.SubmenuRoot {...props} />
    </ContextMenuPresence>
  );
}

export function MenuSubmenuPopup(props: PopupProps) {
  return <PositionedPopup side="right" align="start" {...props} />;
}

type ItemProps = Omit<ComponentProps<typeof BaseMenu.Item>, "className"> & {
  tone?: "default" | "danger";
};

export function MenuItem({ tone = "default", ...props }: ItemProps) {
  return (
    <BaseMenu.Item {...props} data-tone={tone} className="buzz-menu-item" />
  );
}

type LinkItemProps = Omit<
  ComponentProps<typeof BaseMenu.LinkItem>,
  "className"
>;

export function MenuLinkItem(props: LinkItemProps) {
  return <BaseMenu.LinkItem {...props} className="buzz-menu-item" />;
}

type SubmenuTriggerProps = Omit<
  ComponentProps<typeof BaseMenu.SubmenuTrigger>,
  "className"
>;

export function MenuSubmenuTrigger({
  children,
  ...props
}: SubmenuTriggerProps) {
  return (
    <BaseMenu.SubmenuTrigger delay={0} {...props} className="buzz-menu-item">
      {children}
      <CaretRightIcon
        className="buzz-menu-submenu-arrow"
        size={16}
        aria-hidden="true"
      />
    </BaseMenu.SubmenuTrigger>
  );
}

type CheckboxItemProps = Omit<
  ComponentProps<typeof BaseMenu.CheckboxItem>,
  "className"
>;

export function MenuCheckboxItem({ children, ...props }: CheckboxItemProps) {
  return (
    <BaseMenu.CheckboxItem {...props} className="buzz-menu-item">
      <span className="buzz-menu-choice-label">{children}</span>
      <BaseMenu.CheckboxItemIndicator
        className="buzz-menu-item-indicator"
        keepMounted
      >
        <CheckIcon size={16} aria-hidden="true" />
      </BaseMenu.CheckboxItemIndicator>
    </BaseMenu.CheckboxItem>
  );
}

type RadioItemProps = Omit<
  ComponentProps<typeof BaseMenu.RadioItem>,
  "className"
> & { selection?: "check" | "highlight" };

export function MenuRadioItem({
  children,
  selection = "check",
  ...props
}: RadioItemProps) {
  return (
    <BaseMenu.RadioItem
      {...props}
      className="buzz-menu-item"
      data-selection={selection}
    >
      <span className="buzz-menu-choice-label">{children}</span>
      {selection === "check" && (
        <BaseMenu.RadioItemIndicator
          className="buzz-menu-item-indicator"
          keepMounted
        >
          <CheckIcon size={16} aria-hidden="true" />
        </BaseMenu.RadioItemIndicator>
      )}
    </BaseMenu.RadioItem>
  );
}

export function MenuGroupLabel({
  children,
  emphasis = "default",
}: {
  children: ReactNode;
  emphasis?: "default" | "quiet";
}) {
  return (
    <BaseMenu.GroupLabel
      className="buzz-menu-group-label"
      data-emphasis={emphasis}
    >
      {children}
    </BaseMenu.GroupLabel>
  );
}

export function MenuSeparator() {
  return <BaseMenu.Separator className="buzz-menu-separator" />;
}

export function MenuIcon({ children }: { children: ReactNode }) {
  return (
    <span className="buzz-menu-icon" aria-hidden="true">
      {children}
    </span>
  );
}

export function MenuTrailing({ children }: { children: ReactNode }) {
  return <span className="buzz-menu-trailing">{children}</span>;
}

/** Supporting context and status text, outside the menu's keyboard item list. */
export function MenuNote(props: Omit<ComponentProps<"p">, "className">) {
  return <p {...props} className="buzz-menu-note text-body-sm" />;
}

/**
 * Keys that stay put when entries are inserted or reordered: a repeated
 * identity adds its occurrence, so even duplicates never collide.
 */
function stableKeys() {
  const seen = new Map<string, number>();
  return (...identity: unknown[]) => {
    const id = JSON.stringify(identity);
    const count = seen.get(id) ?? 0;
    seen.set(id, count + 1);
    return JSON.stringify([...identity, count]);
  };
}

/** One level of plugin menu entries; groups and submenus recurse. */
function pluginEntries(value: unknown): ReactNode[] {
  // Key by type and label so an insert above keeps an open submenu and the
  // focus inside it. An unlabelled group or radio group goes by its first
  // labelled child; only separators and entries with neither use their
  // position.
  const keyOf = stableKeys();
  return records(value).map((entry, index) => {
    const label = str(entry.label);
    const type = typeof entry.type === "string" ? entry.type : "item";
    const firstChild =
      type === "group" || type === "radio"
        ? records(type === "group" ? entry.items : entry.options)
            .map((child) => str(child.label))
            .find((text) => text !== undefined)
        : undefined;
    const key =
      type === "separator"
        ? JSON.stringify([type, index])
        : label !== undefined
          ? keyOf(type, label)
          : firstChild !== undefined
            ? keyOf(type, null, firstChild)
            : JSON.stringify([type, index]);
    const disabled = entry.disabled === true;
    switch (entry.type) {
      case "separator":
        return <MenuSeparator key={key} />;
      case "checkbox": {
        const onCheckedChange = fn(entry.onCheckedChange);
        if (label === undefined) return null;
        return (
          <MenuCheckboxItem
            key={key}
            checked={entry.checked === true}
            onCheckedChange={(checked) => onCheckedChange?.(checked)}
            disabled={disabled}
          >
            {label}
          </MenuCheckboxItem>
        );
      }
      case "radio": {
        const onValueChange = fn(entry.onValueChange);
        const optionKey = stableKeys();
        return (
          <MenuRadioGroup
            key={key}
            value={str(entry.value) ?? null}
            onValueChange={(next) => {
              if (typeof next === "string") onValueChange?.(next);
            }}
          >
            {label !== undefined && <MenuGroupLabel>{label}</MenuGroupLabel>}
            {records(entry.options).map((option) => {
              const value = str(option.value);
              const text = str(option.label);
              if (value === undefined || text === undefined) return null;
              return (
                <MenuRadioItem
                  key={optionKey(value)}
                  value={value}
                  disabled={option.disabled === true}
                >
                  {text}
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        );
      }
      case "group":
        return (
          <MenuGroup key={key}>
            {label !== undefined && <MenuGroupLabel>{label}</MenuGroupLabel>}
            {pluginEntries(entry.items)}
          </MenuGroup>
        );
      case "submenu":
        if (label === undefined) return null;
        return (
          <MenuSubmenu key={key} disabled={disabled}>
            <MenuSubmenuTrigger disabled={disabled}>{label}</MenuSubmenuTrigger>
            <MenuSubmenuPopup size="compact">
              {pluginEntries(entry.items)}
            </MenuSubmenuPopup>
          </MenuSubmenu>
        );
      case undefined:
      case "item": {
        const select = fn(entry.onSelect);
        if (label === undefined) return null;
        return (
          <MenuItem
            key={key}
            tone={entry.tone === "destructive" ? "danger" : "default"}
            disabled={disabled}
            onClick={select && (() => select())}
          >
            {label}
          </MenuItem>
        );
      }
      default:
        return null;
    }
  });
}

/**
 * Plugin menu entries: items, checkboxes, radio groups, groups, submenus and
 * separators. `SplitButton` takes the same ones.
 */
export const menuEntries = validator<unknown, ReactNode[]>(pluginEntries);

/**
 * The popup a plugin's `Menu` opens. The adapter makes its trigger from
 * `label`, `aria-label`, `icon` and `disabled`.
 */
export const plugin = pluginProps<PopupProps>()({
  align: oneOf("start", "end").or("start"),
  "aria-label": str.from("aria-label", "label"),
  children: menuEntries.from("items"),
});
