import type { ChannelMessage, Profile } from "../relay/contracts";

/** A workflow trigger wakes agents; it is not news for the channel. Only the
 * workflow's owner, or the owner of the agent that owns it, sees it. Others
 * see one that mentions them, or once a thread grows from it, so what reaches
 * them stays reachable. */
export function withoutOthersWorkflowTriggers(
  rows: readonly ChannelMessage[],
  viewer: string | undefined,
  profiles: ReadonlyMap<string, Profile>,
): readonly ChannelMessage[] {
  const hidden = (row: ChannelMessage) =>
    !!row.workflowOwnerId &&
    row.replyCount === 0 &&
    row.workflowOwnerId !== viewer &&
    (!viewer || !row.mentions.includes(viewer)) &&
    (!viewer || profiles.get(row.workflowOwnerId)?.ownerPubkey !== viewer);
  return rows.some(hidden) ? rows.filter((row) => !hidden(row)) : rows;
}
