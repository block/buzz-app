import type { ReactNode, Ref } from "react";
import styles from "./Inbox.module.css";
import { Button } from "../../shared/design-system/ui/Button";
import { Switch } from "../../shared/design-system/ui/Switch";
import { Tabs, type TabItem } from "../../shared/design-system/ui/Tabs";
import {
  MenuRoot,
  MenuTrigger,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
} from "../../shared/design-system/ui/Menu";
import { CaretDownIcon } from "../../shared/design-system/icons";

export type ActivityFilter =
  | "all"
  | "threads"
  | "mentions"
  | "dms"
  | "reactions";
export type SenderFilter = "everyone" | "humans" | "agents";
const views = [
  { value: "all", label: "All" },
  { value: "threads", label: "Threads" },
  { value: "mentions", label: "Mentions" },
  { value: "dms", label: "DMs" },
  { value: "reactions", label: "Reactions" },
] as const;
const senders = [
  { value: "everyone", label: "Anyone" },
  { value: "humans", label: "People" },
  { value: "agents", label: "Agents" },
] as const satisfies readonly { value: SenderFilter; label: string }[];

/**
 * Type tabs, From and Unread as one left-aligned group, like Slack's Activity,
 * so Unread stays in view on a wide page. From's visible label stays short so
 * the bar fits one row in a narrow list; its name says the choice, and a fill
 * shows when it narrows the list.
 */
export function InboxFilters({
  view,
  sender,
  unreadOnly,
  triggerRef,
  onViewChange,
  onSenderChange,
  onUnreadChange,
  status,
  pluginTabs,
  pluginTab,
  onPluginTabChange,
}: {
  view: ActivityFilter;
  sender: SenderFilter;
  unreadOnly: boolean;
  triggerRef: Ref<HTMLButtonElement>;
  onViewChange(view: ActivityFilter): void;
  onSenderChange(sender: SenderFilter): void;
  onUnreadChange(checked: boolean): void;
  /** Refresh status, sharing the last line with Unread so it never adds one. */
  status?: ReactNode;
  /** Plugin tabs after the type tabs. */
  pluginTabs?: readonly TabItem<string>[];
  /** The plugin tab shown instead of the list, whose controls then hide. */
  pluginTab?: string | undefined;
  onPluginTabChange?(tab: string | undefined): void;
}) {
  return (
    <div className={styles.filters}>
      <TypeTabs
        view={view}
        pluginTabs={pluginTabs}
        pluginTab={pluginTab}
        onViewChange={onViewChange}
        onPluginTabChange={onPluginTabChange}
      />
      {!pluginTab && (
        <>
          <FromMenu
            sender={sender}
            triggerRef={triggerRef}
            onSenderChange={onSenderChange}
          />
          <Switch
            label="Unread"
            checked={unreadOnly}
            onCheckedChange={onUnreadChange}
          />
          {status}
        </>
      )}
    </div>
  );
}

/** Who the list's rows are from. Its visible label stays short; its name says
 * the choice, and a fill shows when it narrows the list. */
function FromMenu({
  sender,
  triggerRef,
  onSenderChange,
}: {
  sender: SenderFilter;
  triggerRef: Ref<HTMLButtonElement>;
  onSenderChange(sender: SenderFilter): void;
}) {
  const from = senders.find((entry) => entry.value === sender) ?? senders[0];
  const fromLabel = `From ${from.label.toLowerCase()}`;
  return (
    <MenuRoot>
      <MenuTrigger
        ref={triggerRef}
        render={
          <Button
            size="sm"
            variant={sender === "everyone" ? "ghost" : "subtle"}
            aria-label={fromLabel}
            title={fromLabel}
          >
            From
            <CaretDownIcon size="1rem" />
          </Button>
        }
      />
      <MenuPopup
        aria-label="From"
        style={{ maxHeight: "var(--available-height)" }}
      >
        <MenuRadioGroup
          value={sender}
          onValueChange={(value) => onSenderChange(value as SenderFilter)}
        >
          {senders.map(({ value, label }) => (
            <MenuRadioItem key={value} value={value} closeOnClick>
              {label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </MenuRoot>
  );
}

/** Activity's type tabs, then plugin tabs. Choosing a type shows the list;
 * choosing a plugin tab shows it instead. */
function TypeTabs({
  view,
  pluginTabs = [],
  pluginTab,
  onViewChange,
  onPluginTabChange,
}: {
  view: ActivityFilter;
  pluginTabs?: readonly TabItem<string>[] | undefined;
  pluginTab?: string | undefined;
  onViewChange(view: ActivityFilter): void;
  onPluginTabChange?: ((tab: string | undefined) => void) | undefined;
}) {
  return (
    <div className={styles.typeTabs}>
      <Tabs
        label="Activity type"
        variant="panel"
        size="sm"
        value={pluginTab ?? view}
        items={[...views, ...pluginTabs]}
        onValueChange={(value) => {
          const own = views.find((entry) => entry.value === value);
          onPluginTabChange?.(own ? undefined : value);
          if (own) onViewChange(own.value);
        }}
      />
    </div>
  );
}
