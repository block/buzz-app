import type { ChannelMessage } from "../relay/contracts";
import { safeMessageUrl } from "../relay/message-content";
import type { MessageRenderer } from "../conversation/contracts";
import { calendarDay } from "../../shared/datetime";

export function continuesMessageGroup(
  previous: ChannelMessage | undefined,
  current: ChannelMessage,
): boolean {
  return (
    !!previous &&
    !previous.membership &&
    !current.membership &&
    // Legacy output has no workflow ID: one relay signer is not one workflow.
    !previous.workflowOwnerId &&
    !current.workflowOwnerId &&
    !current.sentFromThread &&
    !previous.sentFromThread &&
    // A relayed line is another agent's, never part of its signer's group.
    !previous.relayedFrom?.verified &&
    !current.relayedFrom?.verified &&
    // A thread title is its own line, the way its thread is its own topic.
    !previous.threadTitle &&
    !current.threadTitle &&
    previous.channelId === current.channelId &&
    previous.authorId === current.authorId &&
    // Agent activity stacks under anything; details are for people too, so
    // they stack with the author's messages.
    (current.audience === "agents" || previous.audience !== "agents") &&
    current.createdAt >= previous.createdAt &&
    current.createdAt - previous.createdAt <= 5 * 60 &&
    calendarDay(previous.createdAt) === calendarDay(current.createdAt)
  );
}

/** Only same-author activity can bridge two public messages. */
export function publicMessageNeighbor(
  rows: readonly ChannelMessage[],
  index: number,
  direction: -1 | 1,
  gutterIds?: ReadonlySet<string>,
) {
  return rows[publicMessageNeighborIndex(rows, index, direction, gutterIds)];
}

function publicMessageNeighborIndex(
  rows: readonly ChannelMessage[],
  index: number,
  direction: -1 | 1,
  gutterIds?: ReadonlySet<string>,
) {
  for (
    let next = index + direction;
    next >= 0 && next < rows.length;
    next += direction
  ) {
    const row = rows[next];
    if (!row || gutterIds?.has(row.id)) continue;
    if (row.audience !== "agents") return next;
    if (rows[index] && row.authorId !== rows[index]?.authorId) break;
  }
  return -1;
}

/** The conversation's latest message for its working cue: the newest public
 * message, past agent-only activity and membership notes. A note about who
 * joined or left sits beside the work it follows; it never pushes a live
 * bubble out of view of the conversation's end. */
export function latestConversationMessage(rows: readonly ChannelMessage[]) {
  return newestRow(rows, (row) => row.audience !== "agents" && !row.membership);
}

/** The newest row passing `test`, without copying every row before it. */
export function newestRow(
  rows: readonly ChannelMessage[],
  test: (row: ChannelMessage) => boolean,
) {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row && test(row)) return row;
  }
  return undefined;
}

/** Bubbles end a group with its avatar; compact lists start it with one. Only
 * the group joined by the current response cue can borrow its playback. */
/** The agent whose reply group's portrait plays: the cue's responding agent,
 * or one whose live bubble joins its own latest message, since in compact rows
 * that bubble hides its portrait and the group's shows instead. */
export function respondingPortraitAgent(
  activity: {
    agents: readonly string[];
    responding: readonly string[];
    joined: readonly string[];
  },
  lastAuthorId: string | undefined,
): string | undefined {
  const cue = activity.agents[0];
  if (cue && activity.responding.includes(cue)) return cue;
  return activity.joined.find((agent) => agent === lastAuthorId);
}

export function responseAvatarAnchors(
  rows: readonly ChannelMessage[],
  respondingAgent: string | undefined,
  sameGroup: (
    previous: ChannelMessage,
    current: ChannelMessage,
  ) => boolean = continuesMessageGroup,
): ReadonlySet<string> {
  if (!respondingAgent) return new Set();
  let index = publicMessageNeighborIndex(rows, rows.length, -1);
  const last = rows[index];
  if (
    last?.authorId !== respondingAgent ||
    last.membership ||
    last.workflowOwnerId
  )
    return new Set();
  let first = last;
  while (index > 0) {
    index = publicMessageNeighborIndex(rows, index, -1);
    const previous = rows[index];
    if (
      !previous ||
      previous.threadRootId !== first.threadRootId ||
      !sameGroup(previous, first)
    )
      break;
    first = previous;
  }
  return new Set([first.id, last.id]);
}

/** Consecutive eligible titles share a measured seam. Day and unread dividers
 * remain in chronological order rather than disappearing inside a stack. */
export function gutterRuns(
  rows: readonly ChannelMessage[],
  eligible: (row: ChannelMessage) => boolean,
  boundary?: string,
) {
  const runs: { ids: string[]; gutter: ChannelMessage[] }[] = [];
  let run: (typeof runs)[number] | undefined;
  for (const row of rows) {
    if (!eligible(row)) {
      run = undefined;
      continue;
    }
    if (
      !run ||
      row.id === boundary ||
      calendarDay(run.gutter[0]?.createdAt ?? row.createdAt) !==
        calendarDay(row.createdAt)
    ) {
      run = { ids: [], gutter: [] };
      runs.push(run);
    }
    run.ids.push(row.id);
    run.gutter.push(row);
  }
  return runs;
}

export const isAttachmentOnly = (row: ChannelMessage) =>
  !row.content.trim() &&
  !row.diff &&
  !row.agentEnvelope &&
  row.attachments.length > 0 &&
  row.attachments.every((attachment) => !!safeMessageUrl(attachment.url));

/** Whether a row draws its whole message itself, like a diff, instead of
 * sitting in a bubble. Timelines ask it of a row's neighbours to space them. */
export const ownsSurface = (
  row: ChannelMessage,
  renderer: MessageRenderer | undefined,
) => !!row.diff || (!isAttachmentOnly(row) && !!renderer?.ownsSurface);
