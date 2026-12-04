// Hands plugins the host's own controls. Each wrapper forwards only the props in
// `contract.ts`, so plugins (usually plain JS) cannot come to depend on internal
// variants or on Base UI's event details.
import {
  type AriaAttributes,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useRef,
} from "react";
import { DotsThreeIcon } from "../../shared/design-system/icons";
import { Accordion } from "../../shared/design-system/ui/Accordion";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { AvatarStack } from "../../shared/design-system/ui/AvatarStack";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { ChoiceRow } from "../../shared/design-system/ui/ChoiceRow";
import { CountBadge } from "../../shared/design-system/ui/CountBadge";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { EmptyState } from "../../shared/design-system/ui/EmptyState";
import { Field } from "../../shared/design-system/ui/Field";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { Input } from "../../shared/design-system/ui/Input";
import { KeyboardShortcut } from "../../shared/design-system/ui/KeyboardShortcut";
import { LoadingRegion } from "../../shared/design-system/ui/LoadingRegion";
import {
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuNote,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRoot,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuPopup,
  MenuSubmenuTrigger,
  MenuTrigger,
} from "../../shared/design-system/ui/Menu";
import { PanelHeader } from "../../shared/design-system/ui/PanelHeader";
import {
  PopoverDescription,
  PopoverPopup,
  PopoverRoot,
  PopoverTitle,
  PopoverTrigger,
} from "../../shared/design-system/ui/Popover";
import { PreferenceRow } from "../../shared/design-system/ui/PreferenceRow";
import { PreviewCard } from "../../shared/design-system/ui/PreviewCard";
import { Radio, RadioGroup } from "../../shared/design-system/ui/RadioGroup";
import { SearchField } from "../../shared/design-system/ui/SearchField";
import { Select, type SelectGroup } from "../../shared/design-system/ui/Select";
import {
  SettingsGroup,
  SettingsGroupExpand,
} from "../../shared/design-system/ui/SettingsGroup";
import { SplitButton } from "../../shared/design-system/ui/SplitButton";
import { Switch } from "../../shared/design-system/ui/Switch";
import { SwitchPreferenceRow } from "../../shared/design-system/ui/SwitchPreferenceRow";
import { Tabs, type TabItem } from "../../shared/design-system/ui/Tabs";
import { Tooltip } from "../../shared/design-system/ui/Tooltip";
import { ValueChip } from "../../shared/design-system/ui/ValueChip";
import type {
  PluginAccordionProps,
  PluginAlertDialogProps,
  PluginAvatarProps,
  PluginAvatarStackProps,
  PluginBadgeProps,
  PluginButtonProps,
  PluginCheckboxProps,
  PluginCountBadgeProps,
  PluginDialogProps,
  PluginEmptyStateProps,
  PluginFieldProps,
  PluginIconButtonProps,
  PluginInputProps,
  PluginKeyboardShortcutProps,
  PluginLoadingRegionProps,
  PluginMenuProps,
  PluginPanelHeaderProps,
  PluginPopoverProps,
  PluginPreferenceRowProps,
  PluginPreviewCardProps,
  PluginRadioGroupProps,
  PluginSearchFieldProps,
  PluginSelectProps,
  PluginSettingsGroupExpandProps,
  PluginSettingsGroupProps,
  PluginSplitButtonProps,
  PluginSwitchPreferenceRowProps,
  PluginSwitchProps,
  PluginTabsProps,
  PluginTooltipProps,
  PluginUi,
  PluginValueChipProps,
} from "./contract";

const tabbable =
  'input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/** Shown on screen. Without `checkVisibility` (before Safari 17.4), check CSS and closed disclosures. */
function rendered(element: HTMLElement) {
  if (element.checkVisibility)
    return element.checkVisibility({ visibilityProperty: true });
  if (getComputedStyle(element).visibility !== "visible") return false;
  for (let node = element; node.parentElement; node = node.parentElement) {
    const parent = node.parentElement;
    if (getComputedStyle(node).display === "none") return false;
    // A closed <details> shows only its summary.
    if (
      parent instanceof HTMLDetailsElement &&
      !parent.open &&
      node !== parent.querySelector(":scope > summary")
    )
      return false;
  }
  return true;
}

/** Not disabled by a fieldset, not inert, and shown on screen. */
function focusable(element: HTMLElement) {
  return (
    !element.matches(":disabled") &&
    !element.closest("[inert]") &&
    rendered(element)
  );
}

/**
 * Plugins cannot pass a focus ref, so start where a form dialog should: on the
 * first body control, else the first action. Header Close gets focus only when
 * there is neither. The title anchor finds this dialog's popup without exposing its ref.
 */
function initialFocus(anchor: RefObject<HTMLSpanElement | null>) {
  return () => {
    const popup = anchor.current?.closest('[role="dialog"]');
    const first = (region: string) =>
      [
        ...(popup
          ?.querySelector(region)
          ?.querySelectorAll<HTMLElement>(tabbable) ?? []),
      ].find(focusable);
    return first(".buzz-dialog-body") ?? first(".buzz-dialog-actions") ?? true;
  };
}

// Plain-JS plugins can pass anything; a value of the wrong type is treated as
// absent, so every control falls back to the same default.
const bool = (value: unknown) =>
  typeof value === "boolean" ? value : undefined;
const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const fn = <T,>(value: T) => (typeof value === "function" ? value : undefined);

/** An unsupported value falls back to the default instead of an internal style. */
function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | undefined {
  return allowed.find((option) => option === value);
}

const list = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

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
function menuItems(items: unknown): ReactNode[] {
  return list(items).map((item, index) => {
    if (typeof item !== "object" || item === null) return null;
    const entry = item as Record<string, unknown>;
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
            {list(entry.options).map((option) => {
              if (typeof option !== "object" || option === null) return null;
              const choice = option as Record<string, unknown>;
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
            {menuItems(entry.items)}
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
              {menuItems(entry.items)}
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
/** The prop only when set, for host props that cannot take `undefined`. */
const optional = <Key extends string, Value>(
  key: Key,
  value: Value | undefined,
) =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<Key, Value>>;

/** Plain-JS lists may hold anything; keep only the objects. */
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null,
      )
    : [];

/**
 * Anchored hints attach handlers and a ref to their trigger. A plugin's own
 * component may drop both, so anything but a native element gets a span.
 */
function anchorable(
  node: unknown,
): ReactElement<Pick<AriaAttributes, "aria-describedby">> {
  return isValidElement<Pick<AriaAttributes, "aria-describedby">>(node) &&
    typeof node.type === "string" ? (
    node
  ) : (
    <span>{node as ReactNode}</span>
  );
}

function selectOptions(value: unknown): SelectGroup["options"] {
  return records(value).flatMap((option) => {
    const value = str(option.value);
    const label = str(option.label);
    if (value === undefined || label === undefined) return [];
    return [
      {
        value,
        label,
        description: option.description as ReactNode,
        disabled: option.disabled === true,
      },
    ];
  });
}

const sizes = ["tiny", "compact", "small", "default", "large", "fill"] as const;
const surfaces = [
  "subtle",
  "panel",
  "accent",
  "categorical-purple",
  "categorical-blue",
  "categorical-green",
  "categorical-amber",
] as const;
const tabVariants = [
  "panel",
  "segmented",
  "segmented-icons",
  "capsule",
  "navigation",
  "chrome",
] as const;

/**
 * A popup's own trigger: a quiet button with `label`, else an icon button
 * named by `aria-label`, else a quiet button showing that name.
 */
function triggerButton(
  props: Readonly<{
    label?: unknown;
    "aria-label"?: unknown;
    icon?: unknown;
    disabled?: unknown;
  }>,
  fallbackIcon?: ReactElement,
) {
  const label = str(props.label);
  const name = str(props["aria-label"]);
  const disabled = props.disabled === true;
  const icon = isValidElement(props.icon) ? props.icon : fallbackIcon;
  return label === undefined && icon !== undefined ? (
    <IconButton
      aria-label={name ?? ""}
      title={name}
      icon={icon}
      disabled={disabled}
    />
  ) : (
    <Button
      variant="ghost"
      size="sm"
      aria-label={label === undefined ? undefined : name}
      disabled={disabled}
    >
      {label !== undefined && isValidElement(props.icon) && props.icon}
      {label ?? name}
    </Button>
  );
}

const accordionVariants = ["default", "settings", "form", "section"] as const;
const stackSizes = ["compact", "small", "mini", "hero", "hero-large"] as const;

/** A list of strings, or nothing when it is not one. */
const strings = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : undefined;

/**
 * Provided as a plain frozen object, not a Cordis `Service`: a service proxies
 * each function it returns anew, and a component type that changes identity on
 * every read would remount on every render. Keys are the public names.
 */
export const pluginUi: PluginUi = Object.freeze({
  Button: ({ children, ...props }: PluginButtonProps) => {
    const onClick = fn(props.onClick);
    return (
      <Button
        variant={
          oneOf(props.variant, [
            "prominent",
            "subtle",
            "ghost",
            "destructive",
          ]) ?? "subtle"
        }
        size={oneOf(props.size, ["sm", "md"]) ?? "md"}
        loading={props.loading === true}
        disabled={props.disabled === true}
        type={oneOf(props.type, ["button", "submit", "reset"]) ?? "button"}
        form={str(props.form)}
        onClick={onClick && (() => onClick())}
        title={str(props.title)}
        aria-label={str(props["aria-label"])}
      >
        {children}
      </Button>
    );
  },
  Input: (props: PluginInputProps) => {
    const onValueChange = fn(props.onValueChange);
    return (
      <Input
        value={str(props.value)}
        defaultValue={str(props.defaultValue)}
        onValueChange={onValueChange && ((value) => onValueChange(value))}
        type={oneOf(props.type, ["text", "password"])}
        placeholder={str(props.placeholder)}
        name={str(props.name)}
        id={str(props.id)}
        disabled={props.disabled === true}
        readOnly={props.readOnly === true}
        maxLength={
          Number.isInteger(props.maxLength) ? props.maxLength : undefined
        }
        aria-label={str(props["aria-label"])}
      />
    );
  },
  Field: (props: PluginFieldProps) => (
    <Field
      label={props.label}
      description={props.description}
      error={props.error}
      optional={props.optional === true}
    >
      {props.children}
    </Field>
  ),
  Switch: (props: PluginSwitchProps) => {
    const onCheckedChange = fn(props.onCheckedChange);
    const shared = {
      checked: bool(props.checked),
      defaultChecked: bool(props.defaultChecked),
      onCheckedChange:
        onCheckedChange && ((checked: boolean) => onCheckedChange(checked)),
      disabled: props.disabled === true,
      name: str(props.name),
      id: str(props.id),
    };
    const label = str(props.label);
    return label === undefined ? (
      <Switch {...shared} aria-label={str(props["aria-label"]) ?? ""} />
    ) : (
      <Switch {...shared} label={label} />
    );
  },
  Dialog: function PluginDialog(props: PluginDialogProps) {
    const anchor = useRef<HTMLSpanElement>(null);
    return (
      <Dialog
        open={props.open === true}
        onOpenChange={(open) => fn(props.onOpenChange)?.(open)}
        title={<span ref={anchor}>{props.title}</span>}
        initialFocus={initialFocus(anchor)}
        description={props.description}
        actions={props.actions}
        size={oneOf(props.size, ["compact", "default"]) ?? "default"}
        dismissOnOutsideClick={props.dismissOnOutsideClick !== false}
        preventClose={props.preventClose === true}
      >
        {props.children}
      </Dialog>
    );
  },
  menuItemKinds: true,
  Menu: (props: PluginMenuProps) => {
    const label = str(props.label);
    const name = str(props["aria-label"]);
    return (
      <MenuRoot>
        <MenuTrigger
          render={triggerButton(
            props,
            <DotsThreeIcon size={16} aria-hidden="true" />,
          )}
        />
        <MenuPopup
          size="compact"
          align={oneOf(props.align, ["start", "end"]) ?? "start"}
          aria-label={name ?? label}
        >
          {menuItems(props.items)}
        </MenuPopup>
      </MenuRoot>
    );
  },
  Avatar: (props: PluginAvatarProps) => {
    const alt = str(props.alt) ?? "";
    return (
      <Avatar
        src={str(props.src)}
        alt={alt}
        fallback={str(props.fallback) ?? alt}
        size={oneOf(props.size, sizes) ?? "default"}
        shape={oneOf(props.shape, ["circle", "squircle"]) ?? "circle"}
        fallbackSurface={oneOf(props.surface, surfaces) ?? "subtle"}
        statusBadge={oneOf(props.status, ["online", "away", "offline"])}
        statusBadgeSize={
          oneOf(props.statusSize, ["default", "small"]) ?? "default"
        }
      />
    );
  },
  Badge: (props: PluginBadgeProps) => (
    <Badge tone={oneOf(props.tone, ["neutral", "success"]) ?? "neutral"}>
      {props.children}
    </Badge>
  ),
  CountBadge: (props: PluginCountBadgeProps) => (
    <CountBadge
      count={Number.isFinite(props.count) ? props.count : 0}
      label={str(props.label) ?? ""}
      placement={oneOf(props.placement, ["row", "corner"]) ?? "row"}
    />
  ),
  Tabs: (props: PluginTabsProps) => {
    const onValueChange = fn(props.onValueChange);
    const tabs = records(props.items).flatMap((tab) => {
      const value = str(tab.value);
      const label = str(tab.label);
      if (value === undefined || label === undefined) return [];
      const onClose = fn(tab.onClose);
      const item: TabItem<string> = {
        value,
        label,
        icon: isValidElement(tab.icon) ? tab.icon : undefined,
        trailing: tab.trailing as ReactNode,
        disabled: tab.disabled === true,
        onClose: onClose && (() => onClose()),
      };
      return [{ item, panel: tab.panel as ReactNode }];
    });
    const panels = tabs.some(({ panel }) => panel !== undefined);
    return (
      <Tabs
        items={tabs.map(({ item }) => item)}
        value={str(props.value) ?? null}
        onValueChange={(value) => onValueChange?.(value)}
        label={str(props.label) ?? ""}
        variant={oneOf(props.variant, tabVariants) ?? "panel"}
        orientation={
          oneOf(props.orientation, ["horizontal", "vertical"]) ?? "horizontal"
        }
        size={oneOf(props.size, ["sm", "md"]) ?? "md"}
        trailingAction={props.trailingAction}
        {...optional(
          "renderPanel",
          panels
            ? (value: string) =>
                tabs.find(({ item }) => item.value === value)?.panel
            : undefined,
        )}
      />
    );
  },
  Tooltip: (props: PluginTooltipProps) => (
    <Tooltip
      content={props.content}
      hint={oneOf(props.hint, ["helpful", "familiar"]) ?? "helpful"}
      side={oneOf(props.side, ["top", "right", "bottom"]) ?? "top"}
    >
      {anchorable(props.children)}
    </Tooltip>
  ),
  PreviewCard: (props: PluginPreviewCardProps) => (
    <PreviewCard
      trigger={anchorable(props.trigger)}
      side={oneOf(props.side, ["top", "right", "bottom", "left"]) ?? "bottom"}
      align={oneOf(props.align, ["start", "center", "end"]) ?? "start"}
      {...optional("aria-label", str(props["aria-label"]))}
    >
      {props.children}
    </PreviewCard>
  ),
  Select: (props: PluginSelectProps) => {
    const onValueChange = fn(props.onValueChange);
    const grouped = records(props.groups);
    const groups: SelectGroup[] =
      grouped.length > 0
        ? grouped.map((group) => ({
            label: str(group.label) ?? "",
            separator: group.separator === true,
            options: selectOptions(group.options),
          }))
        : [{ label: "", options: selectOptions(props.options) }];
    return (
      <Select
        label={str(props.label) ?? ""}
        value={str(props.value) ?? ""}
        groups={groups}
        onValueChange={(value) => onValueChange?.(value)}
        variant={
          oneOf(props.variant, ["field", "preference", "compact"]) ?? "field"
        }
        description={props.description}
        error={props.error}
        disabled={props.disabled === true}
        {...optional("placeholder", str(props.placeholder))}
        {...optional("name", str(props.name))}
      />
    );
  },
  Checkbox: (props: PluginCheckboxProps) => {
    const onCheckedChange = fn(props.onCheckedChange);
    return (
      <Checkbox
        label={props.label}
        checked={bool(props.checked)}
        defaultChecked={bool(props.defaultChecked)}
        onCheckedChange={
          onCheckedChange && ((checked: boolean) => onCheckedChange(checked))
        }
        indeterminate={props.indeterminate === true}
        disabled={props.disabled === true}
        size={oneOf(props.size, ["sm", "md"]) ?? "md"}
        name={str(props.name)}
        id={str(props.id)}
      />
    );
  },
  RadioGroup: (props: PluginRadioGroupProps) => {
    const name = str(props["aria-label"]) ?? "";
    const onValueChange = fn(props.onValueChange);
    const variant =
      oneOf(props.variant, ["default", "card", "tile", "row"]) ?? "default";
    const size = oneOf(props.size, ["sm", "md"]) ?? "md";
    return (
      // Each Radio is a Field item, so the group needs a Field; its label stays
      // for assistive technology only, as the group's name.
      <Field label={name} labelVisibility="hidden" nativeLabel={false}>
        <RadioGroup<string>
          aria-label={name}
          value={str(props.value)}
          defaultValue={str(props.defaultValue)}
          onValueChange={
            onValueChange &&
            ((value: unknown) => {
              if (typeof value === "string") onValueChange(value);
            })
          }
          disabled={props.disabled === true}
          name={str(props.name)}
          size={size}
        >
          {records(props.options).map((option) => {
            const value = str(option.value);
            if (value === undefined) return null;
            return (
              <Radio
                key={value}
                value={value}
                label={option.label as ReactNode}
                description={option.description as ReactNode}
                disabled={option.disabled === true}
                variant={variant}
                size={size}
              />
            );
          })}
        </RadioGroup>
      </Field>
    );
  },
  SettingsGroup: (props: PluginSettingsGroupProps) => (
    <SettingsGroup
      layout={oneOf(props.layout, ["rows", "form", "cards"]) ?? "rows"}
    >
      {props.children}
    </SettingsGroup>
  ),
  SettingsGroupExpand: (props: PluginSettingsGroupExpandProps) => (
    <SettingsGroupExpand open={props.open === true}>
      {props.children}
    </SettingsGroupExpand>
  ),
  PreferenceRow: (props: PluginPreferenceRowProps) => {
    const onClick = fn(props.onClick);
    const shared = {
      title: props.title,
      subtitle: props.subtitle,
      icon: props.icon,
      trailing: props.trailing,
      tone: oneOf(props.tone, ["default", "danger"]) ?? "default",
      disabled: props.disabled === true,
    };
    return onClick ? (
      <PreferenceRow
        {...shared}
        onClick={() => onClick()}
        loading={props.loading === true}
        aria-label={str(props["aria-label"])}
      />
    ) : (
      <PreferenceRow
        {...shared}
        feedback={props.feedback}
        {...optional("controlId", str(props.controlId))}
      />
    );
  },
  EmptyState: (props: PluginEmptyStateProps) => (
    <EmptyState
      title={str(props.title) ?? ""}
      description={props.description}
      icon={props.icon}
      action={props.action}
      level={props.level === 4 ? 4 : 3}
      frame={props.frame === "none" ? "none" : "card"}
    />
  ),
  LoadingRegion: (props: PluginLoadingRegionProps) => {
    const children = props.children;
    return (
      <LoadingRegion
        pending={props.pending === true}
        label={props.label}
        feedback={props.feedback}
        statusVisibility={
          oneOf(props.statusVisibility, ["visible", "screen-reader"]) ??
          "visible"
        }
      >
        {typeof children === "function"
          ? (showPending: boolean) => children(showPending)
          : children}
      </LoadingRegion>
    );
  },
  Accordion: (props: PluginAccordionProps) => {
    const onValueChange = fn(props.onValueChange);
    const items = records(props.items).flatMap((item) => {
      const value = str(item.value);
      if (value === undefined) return [];
      const title = item.title as ReactNode;
      return [
        {
          value,
          title,
          // Settings triggers otherwise take `value` as their name.
          triggerLabel:
            str(item.label) ?? (typeof title === "string" ? title : undefined),
          content: item.content as ReactNode,
        },
      ];
    });
    return (
      <Accordion
        items={items}
        {...optional("value", strings(props.value))}
        {...optional("defaultValue", strings(props.defaultValue))}
        {...optional(
          "onValueChange",
          onValueChange && ((value: string[]) => onValueChange(value)),
        )}
        variant={oneOf(props.variant, accordionVariants) ?? "default"}
        headingLevel={props.headingLevel === 2 ? 2 : 3}
        keepMounted={props.keepMounted === true}
      />
    );
  },
  AlertDialog: (props: PluginAlertDialogProps) => {
    // The host dialog is always open; the plugin's `open` mounts it.
    if (props.open !== true) return null;
    const onOpenChange = fn(props.onOpenChange);
    return (
      <AlertDialog
        title={props.title}
        description={props.description}
        actions={props.actions}
        pending={props.pending === true}
        onClose={() => onOpenChange?.(false)}
      >
        {props.children}
      </AlertDialog>
    );
  },
  Popover: (props: PluginPopoverProps) => {
    const onOpenChange = fn(props.onOpenChange);
    const { title, description } = props;
    const titled = title !== undefined && title !== null && title !== false;
    return (
      <PopoverRoot
        {...optional("open", bool(props.open))}
        {...optional("defaultOpen", bool(props.defaultOpen))}
        {...optional(
          "onOpenChange",
          onOpenChange && ((open: boolean) => onOpenChange(open)),
        )}
      >
        <PopoverTrigger render={triggerButton(props)} />
        <PopoverPopup
          side={
            oneOf(props.side, ["top", "right", "bottom", "left"]) ?? "bottom"
          }
          align={oneOf(props.align, ["start", "center", "end"]) ?? "start"}
          size={
            oneOf(props.size, ["compact", "default", "wide", "fit"]) ??
            "default"
          }
          aria-label={
            titled ? undefined : (str(props.label) ?? str(props["aria-label"]))
          }
        >
          {titled && <PopoverTitle>{title}</PopoverTitle>}
          {description !== undefined && description !== null && (
            <PopoverDescription>{description}</PopoverDescription>
          )}
          {props.children}
        </PopoverPopup>
      </PopoverRoot>
    );
  },
  SearchField: (props: PluginSearchFieldProps) => {
    const onValueChange = fn(props.onValueChange);
    return (
      <SearchField
        value={str(props.value) ?? ""}
        onValueChange={(value: string) => onValueChange?.(value)}
        {...optional("label", str(props.label))}
        {...optional("placeholder", str(props.placeholder))}
        variant={
          oneOf(props.variant, ["default", "capsule", "compact"]) ?? "default"
        }
        description={props.description}
        error={props.error}
        disabled={props.disabled === true}
        {...optional("name", str(props.name))}
        {...optional("id", str(props.id))}
      />
    );
  },
  AvatarStack: (props: PluginAvatarStackProps) => {
    const items = records(props.items).flatMap((item) => {
      const id = str(item.id);
      const name = str(item.name);
      if (id === undefined || name === undefined) return [];
      return [
        {
          id,
          name,
          src: str(item.src),
          shape: oneOf(item.shape, ["circle", "squircle"]) ?? "circle",
        },
      ];
    });
    const max = props.max;
    return (
      <AvatarStack
        items={items}
        size={oneOf(props.size, stackSizes) ?? "compact"}
        max={
          typeof max === "number" && Number.isInteger(max) && max > 0 ? max : 3
        }
      />
    );
  },
  IconButton: (props: PluginIconButtonProps) => {
    const onClick = fn(props.onClick);
    const name = str(props["aria-label"]) ?? "";
    const shared = {
      variant:
        oneOf(props.variant, ["ghost", "subtle", "prominent", "destructive"]) ??
        "ghost",
      size: oneOf(props.size, ["sm", "md"]) ?? "sm",
      loading: props.loading === true,
      disabled: props.disabled === true,
      onClick: onClick && (() => onClick()),
      "aria-pressed": bool(props["aria-pressed"]),
      "aria-expanded": bool(props["aria-expanded"]),
    };
    // Without an icon, the name is the only thing left to show.
    return isValidElement(props.icon) ? (
      <IconButton
        {...shared}
        icon={props.icon}
        aria-label={name}
        title={str(props.title)}
      />
    ) : (
      <Button {...shared} title={str(props.title)}>
        {name}
      </Button>
    );
  },
  SplitButton: ({ children, ...props }: PluginSplitButtonProps) => {
    const onClick = fn(props.onClick);
    return (
      <SplitButton
        menuLabel={str(props.menuLabel) ?? ""}
        menu={menuItems(props.items)}
        variant={
          oneOf(props.variant, ["subtle", "outline", "prominent", "ghost"]) ??
          "subtle"
        }
        size={oneOf(props.size, ["sm", "md"]) ?? "md"}
        loading={props.loading === true}
        disabled={props.disabled === true}
        menuDisabled={props.menuDisabled === true}
        onClick={onClick && (() => onClick())}
        aria-label={str(props["aria-label"])}
      >
        {children}
      </SplitButton>
    );
  },
  ValueChip: (props: PluginValueChipProps) => (
    <ValueChip
      icon={props.icon}
      {...optional("label", str(props.label))}
      {...optional("title", str(props.title))}
    >
      {props.children}
    </ValueChip>
  ),
  KeyboardShortcut: (props: PluginKeyboardShortcutProps) => {
    const text = str(props.text) ?? "";
    return <KeyboardShortcut text={text} label={str(props.label) ?? text} />;
  },
  PanelHeader: (props: PluginPanelHeaderProps) => (
    <PanelHeader
      title={str(props.title) ?? ""}
      icon={props.icon}
      navigation={props.navigation}
      actions={props.actions}
      variant={oneOf(props.variant, ["default", "compact"]) ?? "default"}
    />
  ),
  SwitchPreferenceRow: (props: PluginSwitchPreferenceRowProps) => {
    const onCheckedChange = fn(props.onCheckedChange);
    return (
      <SwitchPreferenceRow
        label={str(props.label) ?? ""}
        {...optional("description", str(props.description))}
        icon={props.icon}
        feedback={props.feedback}
        checked={bool(props.checked)}
        defaultChecked={bool(props.defaultChecked)}
        onCheckedChange={
          onCheckedChange && ((checked: boolean) => onCheckedChange(checked))
        }
        disabled={props.disabled === true}
        name={str(props.name)}
        id={str(props.id)}
        {...optional("aria-label", str(props["aria-label"]))}
      />
    );
  },
});
