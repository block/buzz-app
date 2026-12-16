import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  activityTabOrder,
  type ActivityTabs,
  type RegisteredActivityTab,
} from "../../features/pages/activity-tabs";
import { OwnedContribution } from "../../plugins/OwnedContribution";
import { ContributionBoundary } from "../../features/conversation/ContributionBoundary";
import type { TabItem } from "../../shared/design-system/ui/Tabs";
import styles from "./Inbox.module.css";

const none: readonly RegisteredActivityTab[] = [];
const noTabs = () => none;
const noSubscription = () => () => {};
// Returning to Activity in this app session keeps the plugin tab last shown.
let lastShown: string | undefined;

/** Plugin tabs after Activity's own type tabs, and the one shown, if any.
 * A shown tab whose plugin stops falls back to Activity's list. */
export function useActivityTabs(registry: ActivityTabs | undefined) {
  const snapshot = registry?.snapshot ?? noTabs;
  const registered = useSyncExternalStore(
    registry?.subscribe ?? noSubscription,
    snapshot,
    snapshot,
  );
  const tabs = useMemo(
    () => [...registered].sort(activityTabOrder),
    [registered],
  );
  const [shownKey, setShownKey] = useState(lastShown);
  // A row opened into its tab moves focus to that tab's content, once: the
  // content consumes the request, and choosing a tab clears it.
  const [focusPending, setFocusPending] = useState(false);
  const show = (key: string | undefined) => {
    lastShown = key;
    setShownKey(key);
    setFocusPending(false);
  };
  const focused = () => setFocusPending(false);
  const shown = tabs.find((tab) => tab.key === shownKey);
  /** Opens one of a tab's rows beside the list in the panel it names, or
   * else in the tab itself. */
  const openRow = (
    tab: RegisteredActivityTab,
    id: string,
    openPanel?: (target: string) => boolean,
  ) => {
    if (openRowInPanel(tab, id, openPanel)) return;
    show(tab.key);
    setFocusPending(true);
  };
  return { tabs, shown, show, openRow, focusPending, focused };
}

/** Asks the tab for the panel target of one of its rows and opens it beside
 * the list; false when the tab names none or it can't open. */
function openRowInPanel(
  tab: RegisteredActivityTab,
  id: string,
  openPanel: ((target: string) => boolean) | undefined,
) {
  let target: unknown;
  try {
    target = tab.openRow?.(id);
  } catch {
    return false;
  }
  const named = typeof target === "string" && target !== "";
  return named && !!openPanel?.(target as string);
}

export const activityTabItem = (
  tab: RegisteredActivityTab,
): TabItem<string> => {
  const Badge = tab.badge;
  return {
    value: tab.key,
    label: tab.title,
    // Decorative, so hidden from assistive technology; a plugin's icon can
    // throw too, and it never takes Activity's tabs with it. Each boundary
    // resets for a new registration of the same tab.
    icon: tab.icon && (
      <span aria-hidden="true">
        <ContributionBoundary fallback={null} resetIdentity={tab}>
          {tab.icon}
        </ContributionBoundary>
      </span>
    ),
    trailing: Badge && (
      <ContributionBoundary fallback={null} resetIdentity={tab}>
        <Badge />
      </ContributionBoundary>
    ),
  };
};

/** A plugin tab's content in place of Activity's list, in an error boundary,
 * so a failing tab leaves Activity's tabs usable. */
export function ActivityTabContent({
  tab,
  registry,
  focusPending = false,
  onFocused,
}: {
  tab: RegisteredActivityTab;
  registry: ActivityTabs;
  /** Moves focus here once, as when a row opens into this tab. */
  focusPending?: boolean;
  /** Called after moving focus, so a later remount doesn't take it again. */
  onFocused?: (() => void) | undefined;
}) {
  const section = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!focusPending) return;
    section.current?.focus();
    onFocused?.();
  }, [focusPending, onFocused]);
  return (
    <section
      ref={section}
      tabIndex={-1}
      className={styles.pluginTab}
      aria-label={tab.title}
    >
      <OwnedContribution
        entry={tab}
        registry={registry}
        fallback={
          <p role="alert" className={styles.notice}>
            This tab is unavailable. Activity still works.
          </p>
        }
      >
        {({ component: Content }) => <Content />}
      </OwnedContribution>
    </section>
  );
}
