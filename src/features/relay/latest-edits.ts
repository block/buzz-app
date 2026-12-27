import type { EventData } from "./events";
import { mayEdit } from "./fold";
import { compareIds } from "./message-order";
import type { ReadOptions } from "./reader";
import type { RelaySession } from "./session";

/** The most edits one read asks for. */
const EDIT_LIMIT = 500;

/** The message an edit replaces the text of. */
export const editTarget = (edit: EventData) =>
  edit.tags.find(([name]) => name === "e")?.[1];

/** `event` as its conversation shows it: with the text of the newest of
 * `edits` by someone who may edit it, and that edit's files when it names
 * any. The result is for display; its signature is the original's. */
export function withLatestEdit(
  session: Pick<RelaySession, "profiles" | "workflowAuthority">,
  event: EventData,
  edits: readonly EventData[],
): EventData {
  const channelId = event.tags.find(([name]) => name === "h")?.[1];
  const [edit] = edits
    .filter(
      (item) =>
        editTarget(item) === event.id &&
        mayEdit(
          item,
          event,
          channelId,
          session.workflowAuthority,
          session.profiles.owner,
        ),
    )
    .sort((a, b) => b.created_at - a.created_at || compareIds(a.id, b.id));
  if (!edit) return event;
  const isFile = ([name]: readonly string[]) => name === "imeta";
  return {
    ...event,
    content: edit.content,
    tags: edit.tags.some(isFile)
      ? [
          ...event.tags.filter((tag) => !isFile(tag)),
          ...edit.tags.filter(isFile),
        ]
      : event.tags,
  };
}

/** `events` with their latest edits applied. Search and history reads return
 * original messages, so whoever shows them asks for the edits too. */
export async function readLatestEdits(
  session: RelaySession,
  events: readonly EventData[],
  options: ReadOptions,
): Promise<readonly EventData[]> {
  const edits: EventData[] = [];
  let ids = events.map(({ id }) => id);
  while (ids.length) {
    const page = await session.readPage(
      [{ kinds: [40003], "#e": ids, limit: EDIT_LIMIT }],
      options,
    );
    options.signal?.throwIfAborted();
    edits.push(...page.events);
    if (page.relayCount < EDIT_LIMIT) break;
    // A full page is the newest edits, so a message in it has its latest one.
    // Ask again for the rest, which much-edited messages may have crowded out.
    const found = new Set(page.events.map(editTarget));
    const left = ids.filter((id) => !found.has(id));
    if (left.length === ids.length) break;
    ids = left;
  }
  return events.map((event) => withLatestEdit(session, event, edits));
}
