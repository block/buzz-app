import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { CheckIcon, CaretRightIcon } from "../icons/index";
import { ChoiceRow } from "./ChoiceRow";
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

/** The label alone, or with its description as a second line. */
const rowText = (label: string, description: string | undefined) =>
  description === undefined ? (
    label
  ) : (
    <ChoiceRow label={label} description={description} />
  );

/**
 * Maps plugin items onto the host's menu parts. An item of an unknown `kind`
 * is dropped, so a plugin written for a newer host degrades instead of showing
 * a choice that does nothing. Keys are unique only among siblings.
 */
function pluginItems(value: unknown): ReactNode[] {
  return records(value).map((entry, index) => {
    const kind = entry.kind ?? "action";
    const text = str(entry.label);
    const description = str(entry.description);
    const disabled = entry.disabled === true;
    switch (kind) {
      case "action": {
        if (text === undefined) return null;
        const select = fn(entry.onSelect);
        return (
          <MenuItem
            key={`action:${text}`}
            label={text}
            tone={entry.tone === "destructive" ? "danger" : "default"}
            disabled={disabled}
            onClick={select && (() => select())}
          >
            {rowText(text, description)}
          </MenuItem>
        );
      }
      case "checkbox": {
        if (text === undefined) return null;
        const change = fn(entry.onCheckedChange);
        return (
          <MenuCheckboxItem
            key={`checkbox:${text}`}
            label={text}
            checked={entry.checked === true}
            onCheckedChange={change && ((checked) => change(checked))}
            disabled={disabled}
          >
            {rowText(text, description)}
          </MenuCheckboxItem>
        );
      }
      case "radio": {
        const change = fn(entry.onValueChange);
        return (
          <MenuRadioGroup
            key={`radio:${text ?? index}`}
            value={str(entry.value) ?? ""}
            onValueChange={(value: unknown) => {
              if (typeof value === "string") change?.(value);
            }}
            aria-label={
              text === undefined ? str(entry["aria-label"]) : undefined
            }
          >
            {text !== undefined && <MenuGroupLabel>{text}</MenuGroupLabel>}
            {records(entry.options).map((choice) => {
              const value = str(choice.value);
              const label = str(choice.label);
              if (value === undefined || label === undefined) return null;
              return (
                <MenuRadioItem
                  key={value}
                  value={value}
                  label={label}
                  disabled={choice.disabled === true}
                >
                  {rowText(label, str(choice.description))}
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        );
      }
      case "group":
        return (
          <MenuGroup key={`group:${text ?? index}`}>
            {text !== undefined && <MenuGroupLabel>{text}</MenuGroupLabel>}
            {pluginItems(entry.items)}
          </MenuGroup>
        );
      case "submenu": {
        if (text === undefined) return null;
        return (
          <MenuSubmenu key={`submenu:${text}`}>
            <MenuSubmenuTrigger label={text} disabled={disabled}>
              {text}
            </MenuSubmenuTrigger>
            <MenuSubmenuPopup size="compact" aria-label={text}>
              {pluginItems(entry.items)}
            </MenuSubmenuPopup>
          </MenuSubmenu>
        );
      }
      case "separator":
        // biome-ignore lint/suspicious/noArrayIndexKey: A separator has no identity beyond position.
        return <MenuSeparator key={`separator:${index}`} />;
      case "note": {
        const note = str(entry.text);
        return note === undefined ? null : (
          // biome-ignore lint/suspicious/noArrayIndexKey: Notes may repeat; position is their identity.
          <MenuNote key={`note:${index}`}>{note}</MenuNote>
        );
      }
      default:
        return null;
    }
  });
}

/**
 * Plugin menu items: actions, checkboxes, radio groups, groups, submenus,
 * separators and notes. `SplitButton` takes the same ones.
 */
export const menuItems = validator<unknown, ReactNode[]>(pluginItems);

/**
 * The popup a plugin's `Menu` opens. The adapter makes its trigger from
 * `label`, `aria-label`, `icon` and `disabled`.
 */
export const plugin = pluginProps<PopupProps>()({
  align: oneOf("start", "end").or("start"),
  "aria-label": str.from("aria-label", "label"),
  children: menuItems.from("items"),
});
