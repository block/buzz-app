import { useId, useMemo, useSyncExternalStore } from "react";
import type {
  ActivityRow,
  RegisteredActivityTab,
} from "../../features/pages/activity-tabs";
import { ContributionBoundary } from "../../features/conversation/ContributionBoundary";
import { MessageListRow } from "../../features/messages/MessageListRow";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { relativeTimestamp } from "../../shared/relative-timestamp";

/** A plugin tab's row in Activity's list, ordered by `createdAt` among its own. */
export type ActivityTabListRow = Readonly<{
  id: string;
  createdAt: number;
  tab: RegisteredActivityTab;
  row: ActivityRow;
}>;

const MAX_ROWS = 50;
const noRows: readonly ActivityRow[] = [];
function isRow(row: ActivityRow) {
  return (
    !!row &&
    typeof row.id === "string" &&
    typeof row.sender === "string" &&
    !!row.sender.trim() &&
    typeof row.preview === "string" &&
    typeof row.time === "number" &&
    // A time Date can't hold, such as nanoseconds, is no row.
    Number.isFinite(new Date(row.time * 1000).getTime()) &&
    typeof row.unread === "boolean"
  );
}

/** A tab's rows; a throwing or malformed snapshot shows none. */
function read(tab: RegisteredActivityTab) {
  try {
    const rows = tab.rows?.snapshot();
    return Array.isArray(rows) ? rows : noRows;
  } catch {
    return noRows;
  }
}

/** A tab's newest valid rows, keyed and ordered as Activity's list orders. */
function listRows(
  tab: RegisteredActivityTab,
  rows: readonly ActivityRow[],
): ActivityTabListRow[] {
  return rows
    .filter(isRow)
    .sort((a, b) => b.time - a.time)
    .slice(0, MAX_ROWS)
    .map((row) => ({
      id: `${tab.key}/${row.id}`,
      createdAt: row.time,
      tab,
      // A copy the host owns: a plugin that changes a row object in place and
      // publishes a new array still shows the change.
      row: {
        id: row.id,
        sender: row.sender,
        preview: row.preview,
        time: row.time,
        unread: row.unread,
      },
    }));
}

const sameRow = (a: ActivityTabListRow, b: ActivityTabListRow | undefined) =>
  !!b &&
  a.id === b.id &&
  a.tab === b.tab &&
  a.row.sender === b.row.sender &&
  a.row.preview === b.row.preview &&
  a.row.time === b.row.time &&
  a.row.unread === b.row.unread;
function sameRows(
  next: readonly ActivityTabListRow[],
  last: readonly ActivityTabListRow[],
) {
  return (
    next.length === last.length && next.every((row, i) => sameRow(row, last[i]))
  );
}

/** A tab's rows, or none when its snapshot holds something that can't be
 * read, such as a getter that throws: one plugin never breaks Activity. */
function safeListRows(
  tab: RegisteredActivityTab,
  rows: readonly ActivityRow[],
): ActivityTabListRow[] {
  try {
    return listRows(tab, rows);
  } catch {
    return [];
  }
}

/** Every plugin tab's rows, kept while their snapshots are the same objects. */
function tabRowsStore(tabs: readonly RegisteredActivityTab[]) {
  let inputs: readonly (readonly ActivityRow[])[] = [];
  let value: readonly ActivityTabListRow[] = [];
  return {
    subscribe(listener: () => void) {
      const removers = tabs.map((tab) => {
        try {
          return tab.rows?.subscribe(listener);
        } catch {
          return undefined;
        }
      });
      return () => {
        for (const remove of removers)
          try {
            remove?.();
          } catch {
            /* A plugin's remover can't break Activity. */
          }
      };
    },
    snapshot() {
      const next = tabs.map(read);
      if (
        next.length === inputs.length &&
        next.every((rows, i) => rows === inputs[i])
      )
        return value;
      inputs = next;
      // A plugin may build a new array on every read: keep the last value
      // while its rows read the same, so Activity doesn't re-render forever.
      const rows = next.flatMap((list, i) =>
        safeListRows(tabs[i] as RegisteredActivityTab, list),
      );
      if (!sameRows(rows, value)) value = rows;
      return value;
    },
  };
}

export function useActivityTabRows(tabs: readonly RegisteredActivityTab[]) {
  const store = useMemo(() => tabRowsStore(tabs), [tabs]);
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}

/** A plugin tab's row, drawn as Activity's own rows are. A row that fails to
 * draw is left out, and the rest of Activity stays. */
export function ActivityTabRowButton(props: {
  item: ActivityTabListRow;
  onOpen(): void;
}) {
  return (
    <ContributionBoundary fallback={null}>
      <TabRow {...props} />
    </ContributionBoundary>
  );
}

function TabRow({
  item: { tab, row },
  onOpen,
}: {
  item: ActivityTabListRow;
  onOpen(): void;
}) {
  // The preview tells two rows from one sender apart for screen readers.
  const previewId = useId();
  return (
    <MessageListRow
      aria-label={`Open ${row.sender} in ${tab.title}`}
      aria-describedby={previewId}
      previewId={previewId}
      avatar={<Avatar size="fill" alt="" fallback={row.sender} />}
      sender={row.sender}
      source={tab.title}
      time={
        <time dateTime={new Date(row.time * 1000).toISOString()}>
          {relativeTimestamp(row.time)}
        </time>
      }
      unread={row.unread}
      preview={row.preview}
      onClick={onOpen}
    />
  );
}
