import { type Context, Service } from "@deepseek-ai/cordis";
import { isValidElement, type ComponentType, type ReactElement } from "react";
import {
  createContributions,
  type Contribution,
} from "../../plugins/contributions";

/**
 * A plugin tab in the Activity page's own tab row, after its type tabs.
 *
 * The plugin owns the words, the badge and everything inside `component`.
 * Buzz owns the tab row, its order, focus, keyboard and error containment,
 * and which tab is selected. Buzz mounts `component` in place of Activity's
 * list only while its tab is selected, in an error boundary, so a failing tab
 * leaves Activity usable.
 * A tab is a place to show the plugin's own content; it does not authorize
 * reading or changing Activity's rows.
 */
export type ActivityTab = Readonly<{
  /** Unique within the plugin. */
  id: string;
  /** The tab's visible label and accessible name. */
  title: string;
  /** Decorative; Buzz hides it from assistive technology. */
  icon?: ReactElement | undefined;
  /** Drawn after the title while mounted, such as a `ui.CountBadge`; return
   * `null` for none. Buzz contains its errors. */
  badge?: ComponentType | undefined;
  /** The tab's content while it is selected. */
  component: ComponentType;
  /** Rows Activity's All list shows among its own, newest first by `time`,
   * while From is Anyone; Unread keeps only unread ones. Buzz draws each row
   * as its own Activity rows look, with the tab's title as its source, and
   * shows at most the newest 50. A throwing snapshot shows no rows. */
  rows?: ActivityRows | undefined;
  /** Called when one of `rows` is opened. Return a target that one of the
   * plugin's panels claims to show the row beside Activity's list, in its
   * side pane; otherwise, or when the panel can't open, Buzz selects this
   * tab, so the content can show that row. A throw counts as no target. */
  openRow?: ((id: string) => unknown) | undefined;
}>;

/** One row a plugin tab adds to Activity's All list. Pure presentation: Buzz
 * reads nothing else from it and changes nothing when it shows. */
export type ActivityRow = Readonly<{
  /** Unique within the tab. */
  id: string;
  /** Who the row is from; also the avatar's initials. */
  sender: string;
  /** Plain text under the sender. */
  preview: string;
  /** Unix seconds. */
  time: number;
  unread: boolean;
}>;

export type ActivityRows = Readonly<{
  snapshot(): readonly ActivityRow[];
  /** Calls `listener` when the snapshot changes; returns a remover. */
  subscribe(listener: () => void): () => void;
}>;

export type RegisteredActivityTab = Contribution<ActivityTab>;

export type ActivityTabs = Readonly<{
  /** Adds a tab while the plugin runs. Throws on an invalid tab or a repeated
   * `id`. Returns a function that removes it sooner. */
  register(tab: ActivityTab): () => void;
  /** Every running plugin's tabs, in registration order. */
  snapshot(): readonly RegisteredActivityTab[];
  subscribe(listener: () => void): () => void;
}>;

const validId = /^[a-z0-9][a-z0-9._-]*$/;
const optional = (value: unknown, valid: (value: unknown) => boolean) =>
  value === undefined || valid(value);
const isFunction = (value: unknown) => typeof value === "function";
const isRows = (rows: unknown) =>
  !!rows &&
  isFunction((rows as ActivityRows).snapshot) &&
  isFunction((rows as ActivityRows).subscribe);
const isActivityTab = (tab: ActivityTab) =>
  !!tab &&
  typeof tab.id === "string" &&
  validId.test(tab.id) &&
  typeof tab.title === "string" &&
  !!tab.title.trim() &&
  optional(tab.icon, isValidElement) &&
  optional(tab.badge, isFunction) &&
  isFunction(tab.component) &&
  optional(tab.rows, isRows) &&
  optional(tab.openRow, isFunction);

/** Plugin tabs follow Activity's own type tabs, ordered by contribution key (plugin ID,
 * then tab ID), so enable order never decides. */
export const activityTabOrder = (
  a: RegisteredActivityTab,
  b: RegisteredActivityTab,
) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

export class ActivityTabsService extends Service implements ActivityTabs {
  private readonly tabs;

  constructor(ctx: Context) {
    super(ctx, "activityTabs");
    this.tabs = createContributions<ActivityTab>(ctx);
  }

  snapshot = () => this.tabs.snapshot();
  subscribe = (listener: () => void) => this.tabs.subscribe(listener);

  register(tab: ActivityTab) {
    if (!isActivityTab(tab))
      throw new Error("An Activity tab needs an id, title and component");
    return this.tabs.register(this.ctx, { ...tab, title: tab.title.trim() });
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Read with `ctx.reflect.get("activityTabs")` on older hosts. */
    activityTabs?: ActivityTabs;
  }
}
