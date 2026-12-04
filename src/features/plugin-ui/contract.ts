// Shared controls for plugins that cannot import app source. These props are
// the whole contract, kept narrow so the host can restyle and migrate the
// controls underneath without plugins noticing.
import type { ReactElement, ReactNode } from "react";

// `children` is optional so `createElement(type, props, ...children)` type-checks.
export type PluginButtonProps = Readonly<{
  children?: ReactNode;
  /** Default `subtle`. */
  variant?: "prominent" | "subtle" | "ghost" | "destructive" | undefined;
  /** Default `md`. */
  size?: "sm" | "md" | undefined;
  /** Shows a spinner and ignores activation while keeping the button's size. */
  loading?: boolean | undefined;
  disabled?: boolean | undefined;
  /** Default `button`. */
  type?: "button" | "submit" | "reset" | undefined;
  /** The `id` of the form it submits, for a Dialog action outside the body's form. */
  form?: string | undefined;
  onClick?: (() => void) | undefined;
  /** Shown as the host's tooltip. */
  title?: string | undefined;
  "aria-label"?: string | undefined;
}>;

// No `autoFocus`: in a Dialog it focuses the Input before the Dialog records
// the opener, so Escape would lose the way back to it.
export type PluginInputProps = Readonly<{
  value?: string | undefined;
  defaultValue?: string | undefined;
  onValueChange?: ((value: string) => void) | undefined;
  /**
   * Default `text`. No `required`, `email` or `url`: native validation would
   * block the form's submit before the plugin can show its `Field` error.
   */
  type?: "text" | "password" | undefined;
  placeholder?: string | undefined;
  name?: string | undefined;
  id?: string | undefined;
  disabled?: boolean | undefined;
  readOnly?: boolean | undefined;
  maxLength?: number | undefined;
  /** Needed only outside a `Field`, which labels its control. */
  "aria-label"?: string | undefined;
}>;

/** Labels the one Input it contains and announces `error`. A Switch labels itself. */
export type PluginFieldProps = Readonly<{
  label: ReactNode;
  /** Hidden while `error` is shown. */
  description?: ReactNode;
  /** Marks the field invalid. */
  error?: ReactNode;
  /** Adds an "Optional" note to the label. */
  optional?: boolean | undefined;
  children?: ReactNode;
}>;

/** Applies immediately; do not put it behind a Save action. */
export type PluginSwitchProps = Readonly<
  {
    checked?: boolean | undefined;
    defaultChecked?: boolean | undefined;
    onCheckedChange?: ((checked: boolean) => void) | undefined;
    disabled?: boolean | undefined;
    name?: string | undefined;
    id?: string | undefined;
  } & (
    | { label: string; "aria-label"?: undefined }
    | { label?: undefined; "aria-label": string }
  )
>;

/**
 * A modal; the host owns its portal, focus trap, Escape and focus return. It
 * opens on the first control in its body, else its first action.
 */
export type PluginDialogProps = Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** Introductory copy under the title, not a body paragraph. */
  description?: ReactNode;
  children?: ReactNode;
  /** Footer buttons: Cancel first, then the completing action. */
  actions?: ReactNode;
  /** Default `default`. */
  size?: "compact" | "default" | undefined;
  /** Default `true`. Set `false` when it holds a draft that a stray click would lose. */
  dismissOnOutsideClick?: boolean | undefined;
  /** Blocks every way of dismissing it, for example while saving. */
  preventClose?: boolean | undefined;
}>;

export type PluginMenuAction = Readonly<{
  /** Absent on a plain action, which every host with `Menu` supports. */
  kind?: "action" | undefined;
  /** Unique within the menu. Typeahead matches it. */
  label: string;
  /** A second line under the label. */
  description?: string | undefined;
  /** Called with no arguments. The menu closes, so it can open a `Dialog`. */
  onSelect: () => void;
  /** Default `default`. `destructive` is for an item that deletes or discards. */
  tone?: "default" | "destructive" | undefined;
  disabled?: boolean | undefined;
}>;

/** An independent on/off choice with a check mark. The menu stays open. */
export type PluginMenuCheckbox = Readonly<{
  kind: "checkbox";
  label: string;
  description?: string | undefined;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean | undefined;
}>;

/** One choice from `options`, checked by `value`. The menu stays open. */
export type PluginMenuRadioGroup = Readonly<{
  kind: "radio";
  /** A heading that names the choices. Without it, give the group an `aria-label`. */
  label?: string | undefined;
  "aria-label"?: string | undefined;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly Readonly<{
    /** Unique within the group. */
    value: string;
    label: string;
    description?: string | undefined;
    disabled?: boolean | undefined;
  }>[];
}>;

/** Related items under a heading, which is not an item and cannot be picked. */
export type PluginMenuGroup = Readonly<{
  kind: "group";
  label: string;
  items: readonly PluginMenuItem[];
}>;

/** A row that opens `items` beside it, by pointer or the arrow keys. */
export type PluginMenuSubmenu = Readonly<{
  kind: "submenu";
  label: string;
  items: readonly PluginMenuItem[];
  disabled?: boolean | undefined;
}>;

/** A line between groups of items. */
export type PluginMenuSeparator = Readonly<{ kind: "separator" }>;

/** Short supporting text, such as what a choice applies to. Not an item. */
export type PluginMenuNote = Readonly<{ kind: "note"; text: string }>;

/**
 * A plain action, or on hosts with `ui.menuItemKinds === true`, one of the
 * other kinds. Older hosts drop items without a `label` and show the rest as
 * plain actions, so check the flag before passing a `kind`.
 */
export type PluginMenuItem =
  | PluginMenuAction
  | PluginMenuCheckbox
  | PluginMenuRadioGroup
  | PluginMenuGroup
  | PluginMenuSubmenu
  | PluginMenuSeparator
  | PluginMenuNote;

/**
 * An action menu on its own trigger. The host owns the popup above clipping
 * containers, highlight, arrow keys, typeahead, submenu placement, Escape and
 * focus return.
 */
export type PluginMenuProps = Readonly<
  {
    items: readonly PluginMenuItem[];
    /** Shown before `label`, or alone. Default the host's More icon. */
    icon?: ReactElement | undefined;
    disabled?: boolean | undefined;
    /** Default `start`. `end` lines the menu up with the trigger's end edge. */
    align?: "start" | "end" | undefined;
  } & (
    | { label: string; "aria-label"?: string | undefined }
    /** Without a visible `label`, the trigger is an icon button with this name and hint. */
    | { label?: undefined; "aria-label": string }
  )
>;

/** A person's or channel's picture, with its initial while it loads or fails. */
export type PluginAvatarProps = Readonly<{
  /** An image URL. Without one, or when it fails, the avatar shows `fallback`'s initial. */
  src?: string | undefined;
  /** The name it stands for, read by assistive technology. `""` when a name is beside it. */
  alt: string;
  /** The name whose first letter is the fallback. */
  fallback: string;
  /** Default `default`. `fill` takes its container's size. */
  size?:
    | "tiny"
    | "compact"
    | "small"
    | "default"
    | "large"
    | "fill"
    | undefined;
  /** Default `circle`. Agents use `squircle`. */
  shape?: "circle" | "squircle" | undefined;
  /** Default `subtle`. A categorical fill gives a channel a stable color. */
  surface?:
    | "subtle"
    | "panel"
    | "accent"
    | "categorical-purple"
    | "categorical-blue"
    | "categorical-green"
    | "categorical-amber"
    | undefined;
  /** A presence dot, also read with `alt`. */
  status?: "online" | "away" | "offline" | undefined;
  /** Default `default`. `small` keeps presence quiet beside a count. */
  statusSize?: "default" | "small" | undefined;
}>;

/** Quiet, non-interactive metadata. Use `CountBadge` for counts. */
export type PluginBadgeProps = Readonly<{
  children?: ReactNode;
  /** Default `neutral`. */
  tone?: "neutral" | "success" | undefined;
}>;

/** A count bubble that caps at 99+. Renders nothing for 0 or less. */
export type PluginCountBadgeProps = Readonly<{
  count: number;
  /** The exact meaning, read aloud, such as "5 drafts". */
  label: string;
  /** Default `row`. `corner` overlays an identity tile's top-right corner. */
  placement?: "row" | "corner" | undefined;
}>;

export type PluginTab = Readonly<{
  /** Unique among the tabs. */
  value: string;
  label: string;
  icon?: ReactElement | undefined;
  /** Shown after the label, such as a `CountBadge`. */
  trailing?: ReactNode;
  disabled?: boolean | undefined;
  /** Shows a close button; Delete and middle-click close it too. */
  onClose?: (() => void) | undefined;
  /** The tab's content. With any `panel`, the host renders every tab's panel. */
  panel?: ReactNode;
}>;

/** Tabs or a segmented filter. Controlled: the plugin owns `value`. */
export type PluginTabsProps = Readonly<{
  items: readonly PluginTab[];
  value: string | null;
  onValueChange: (value: string) => void;
  /** The tab list's name. */
  label: string;
  /**
   * Default `panel`, an underline for a plain surface. `segmented` and
   * `segmented-icons` are filters on an opaque surface; `capsule` is outlined
   * pills; `navigation` is a vertical list; `chrome` belongs on the app gradient.
   */
  variant?:
    | "panel"
    | "segmented"
    | "segmented-icons"
    | "capsule"
    | "navigation"
    | "chrome"
    | undefined;
  /** Default `horizontal`. */
  orientation?: "horizontal" | "vertical" | undefined;
  /** Default `md`. Only segmented tracks change size. */
  size?: "sm" | "md" | undefined;
  /** A node after the list, such as an add button. */
  trailingAction?: ReactNode;
}>;

/**
 * A short hint that describes its trigger. The trigger keeps its own name.
 * For a `ui.Button`, pass `title` instead.
 */
export type PluginTooltipProps = Readonly<{
  /** A native element such as `<button>`; anything else is wrapped in a `<span>`. */
  children: ReactNode;
  content: ReactNode;
  /** Default `helpful`. `familiar` waits longer, for a hint people know. */
  hint?: "helpful" | "familiar" | undefined;
  /** Default `top`. */
  side?: "top" | "right" | "bottom" | undefined;
}>;

/**
 * Supplementary context for something the person points at or focuses. It
 * never takes focus; keep the trigger's own action complete without it.
 */
export type PluginPreviewCardProps = Readonly<{
  /** A native element such as `<a>`; anything else is wrapped in a `<span>`. */
  trigger: ReactNode;
  children?: ReactNode;
  /** Default `bottom`. */
  side?: "top" | "right" | "bottom" | "left" | undefined;
  /** Default `start`. */
  align?: "start" | "center" | "end" | undefined;
  "aria-label"?: string | undefined;
}>;

export type PluginSelectOption = Readonly<{
  value: string;
  label: string;
  description?: ReactNode;
  disabled?: boolean | undefined;
}>;

/** A labelled single choice from a popup list. Controlled: pass `value`. */
export type PluginSelectProps = Readonly<{
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  /** Ungrouped options. Ignored when `groups` is given. */
  options?: readonly PluginSelectOption[] | undefined;
  /** Options under headings. `separator` draws a line before its group. */
  groups?:
    | readonly Readonly<{
        label: string;
        separator?: boolean | undefined;
        options: readonly PluginSelectOption[];
      }>[]
    | undefined;
  /**
   * Default `field`: a form field with its label above. `preference` is a
   * settings row with the label as its title; `compact` hides the label.
   */
  variant?: "field" | "preference" | "compact" | undefined;
  description?: ReactNode;
  error?: ReactNode;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  name?: string | undefined;
}>;

/** Applies immediately, like `Switch`, unless it sits in a form with a Save action. */
export type PluginCheckboxProps = Readonly<{
  label: ReactNode;
  checked?: boolean | undefined;
  defaultChecked?: boolean | undefined;
  onCheckedChange?: ((checked: boolean) => void) | undefined;
  /** Shows the mixed state. */
  indeterminate?: boolean | undefined;
  disabled?: boolean | undefined;
  /** Default `md`. */
  size?: "sm" | "md" | undefined;
  name?: string | undefined;
  id?: string | undefined;
}>;

/** One choice among a few visible options. */
export type PluginRadioGroupProps = Readonly<{
  options: readonly Readonly<{
    value: string;
    label: ReactNode;
    description?: ReactNode;
    disabled?: boolean | undefined;
  }>[];
  value?: string | undefined;
  defaultValue?: string | undefined;
  onValueChange?: ((value: string) => void) | undefined;
  /** The group's name. */
  "aria-label": string;
  /** Default `default`. `card` and `row` suit settings; `tile` drops the dot. */
  variant?: "default" | "card" | "tile" | "row" | undefined;
  /** Default `md`. */
  size?: "sm" | "md" | undefined;
  disabled?: boolean | undefined;
  name?: string | undefined;
}>;

/** A quiet boundary around related `PreferenceRow`s or form fields. */
export type PluginSettingsGroupProps = Readonly<{
  children?: ReactNode;
  /** Default `rows`, divided. `form` spaces fields; `cards` frames each child. */
  layout?: "rows" | "form" | "cards" | undefined;
}>;

/**
 * Rows that a choice in the row above reveals, inside a `rows` group. They
 * mount when first opened; closed again, they keep their state but leave the
 * tab order.
 */
export type PluginSettingsGroupExpandProps = Readonly<{
  open: boolean;
  children?: ReactNode;
}>;

/** A settings row: title, subtitle and a trailing control, or one whole-row action. */
export type PluginPreferenceRowProps = Readonly<{
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  /** A control or value. With `onClick`, only a non-interactive value. */
  trailing?: ReactNode;
  /** Makes the whole row one button. */
  onClick?: (() => void) | undefined;
  /** With `onClick`: busy, and ignores presses. */
  loading?: boolean | undefined;
  /** Without `onClick`: an inline error or status under the row. */
  feedback?: ReactNode;
  /** Without `onClick`: the `id` of the trailing control the title labels. */
  controlId?: string | undefined;
  /** Default `default`. `danger` is for a row that deletes or signs out. */
  tone?: "default" | "danger" | undefined;
  disabled?: boolean | undefined;
  /** With `onClick`: a name when `title` is not plain text. */
  "aria-label"?: string | undefined;
}>;

/** A card for an empty, setup or status view. */
export type PluginEmptyStateProps = Readonly<{
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  /** A `Button`, usually one. */
  action?: ReactNode;
  /** Default `3`, the heading level. */
  level?: 3 | 4 | undefined;
  /** Default `card`. `none` inside a surface that already frames it. */
  frame?: "card" | "none" | undefined;
}>;

/**
 * Delays loading feedback, never content: the status appears only after a
 * second of `pending`, so quick loads do not flash.
 */
export type PluginLoadingRegionProps = Readonly<{
  pending: boolean;
  /** The delayed status, such as "Loading messages". */
  label: ReactNode;
  /** The content, or a function for placeholders on the same delay as the status. */
  children?: ReactNode | ((showPending: boolean) => ReactNode);
  /** An immediate error or retry, shown in the status slot. */
  feedback?: ReactNode;
  /** Default `visible`. `screen-reader` announces without a visible row. */
  statusVisibility?: "visible" | "screen-reader" | undefined;
}>;

type Control<Props> = ((props: Props) => ReactElement | null) | undefined;

export type PluginUi = Readonly<{
  Button: (props: PluginButtonProps) => ReactElement;
  Input: (props: PluginInputProps) => ReactElement;
  Field: (props: PluginFieldProps) => ReactElement;
  Switch: (props: PluginSwitchProps) => ReactElement;
  Dialog: (props: PluginDialogProps) => ReactElement;
  // Each control below is absent on hosts from before it was added; fall back
  // when it is missing. `Menu` came first; the rest arrived together, so
  // `Select` marks a host with all of them.
  Menu?: Control<PluginMenuProps>;
  /**
   * `true` when `Menu` takes items with a `kind`: checkboxes, radio groups,
   * groups, submenus, separators and notes, and a `description` on items.
   */
  menuItemKinds?: true | undefined;
  Avatar?: Control<PluginAvatarProps>;
  Badge?: Control<PluginBadgeProps>;
  CountBadge?: Control<PluginCountBadgeProps>;
  Tabs?: Control<PluginTabsProps>;
  Tooltip?: Control<PluginTooltipProps>;
  PreviewCard?: Control<PluginPreviewCardProps>;
  Select?: Control<PluginSelectProps>;
  Checkbox?: Control<PluginCheckboxProps>;
  RadioGroup?: Control<PluginRadioGroupProps>;
  SettingsGroup?: Control<PluginSettingsGroupProps>;
  SettingsGroupExpand?: Control<PluginSettingsGroupExpandProps>;
  PreferenceRow?: Control<PluginPreferenceRowProps>;
  EmptyState?: Control<PluginEmptyStateProps>;
  LoadingRegion?: Control<PluginLoadingRegionProps>;
}>;

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Read with `ctx.reflect.get("ui")` so older hosts return `undefined`. */
    ui?: PluginUi;
  }
}
