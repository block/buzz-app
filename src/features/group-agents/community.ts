import { memberAuthority } from "../channel-members/administration-protocol";
import { canAddMembers } from "../channel-members/members";
import type { ChannelSummary } from "../relay/contracts";
import { newer, type ReadFilter, type RelayEvent } from "../relay/events";
import type { RelaySession } from "../relay/session";
import {
  activeGroupBinding,
  canManageGroupAgents,
  groupAddress,
  GROUP_BINDING_RECEIPT_KIND,
  type GroupAddress,
} from "./binding";

function readEvidence(
  session: RelaySession,
  filters: readonly ReadFilter[],
  signal: AbortSignal,
) {
  if (!session.snapshotRead)
    throw new Error("Verified relay reads are unavailable.");
  return session.snapshotRead(filters, { signal, priority: "foreground" });
}

export function isGroupAgentDestination(
  session: RelaySession,
  channel?: ChannelSummary,
) {
  return (
    !!channel &&
    (channel.channelType === "stream" || channel.channelType === "forum") &&
    canAddMembers(session, channel)
  );
}

async function readChannelAuthority(
  session: RelaySession,
  channel: { relay: string; id: string; viewer: string },
  signal: AbortSignal,
) {
  const { relay, id: channelId, viewer } = channel;
  const events = await readEvidence(
    session,
    [39000, 39001, 39002].map((kind) => ({
      kinds: [kind],
      authors: [relay],
      "#d": [channelId],
      limit: 1,
      consistency: "strong" as const,
    })),
    signal,
  );
  return {
    authority: memberAuthority(events, channelId, viewer, relay),
    adminsOnly: events.some(
      (event) =>
        event.kind === 39000 &&
        event.tags.some(
          ([name, value]) => name === "admin_adds" && value !== "false",
        ),
    ),
  };
}

export async function requireGroupRole(
  session: RelaySession,
  owner: GroupAddress,
  signal: AbortSignal,
) {
  const viewer = session.viewer;
  if (!viewer || session.workflowAuthority !== owner.relay)
    throw new Error("This group is on another community.");
  const { authority } = await readChannelAuthority(
    session,
    { relay: owner.relay, id: owner.group, viewer },
    signal,
  );
  if (
    !authority.group ||
    !authority.canRemoveOwnedAgent ||
    !canManageGroupAgents(authority.roles[viewer])
  )
    throw new Error("You need a current group role to manage its agents.");
}

export async function readGroupAgents(
  session: RelaySession,
  owner: GroupAddress,
  signal: AbortSignal,
) {
  const events = await readEvidence(
    session,
    [
      {
        kinds: [GROUP_BINDING_RECEIPT_KIND],
        authors: [owner.relay],
        "#a": [groupAddress(owner)],
        limit: 100,
        consistency: "strong",
      },
    ],
    signal,
  );
  return events.flatMap((event) => activeGroupBinding(event, owner) ?? []);
}

export async function inviteGroupAgent(
  session: RelaySession,
  owner: GroupAddress,
  invite: { pubkey: string; channelId: string },
  signal: AbortSignal,
) {
  const { pubkey, channelId } = invite;
  const destination =
    session.channels.get?.(channelId) ??
    session.channels
      .list()
      .channels.find((channel) => channel.id === channelId);
  const viewer = session.viewer;
  if (!viewer || !isGroupAgentDestination(session, destination))
    throw new Error("You cannot add members to this channel.");
  const { authority, adminsOnly } = await readChannelAuthority(
    session,
    { relay: owner.relay, id: channelId, viewer },
    signal,
  );
  if (
    !canManageGroupAgents(authority.roles[viewer]) ||
    (adminsOnly && !authority.canManage)
  )
    throw new Error("You cannot add members to this channel.");
  await requireGroupRole(session, owner, signal);
  const events = await readEvidence(
    session,
    [
      {
        kinds: [GROUP_BINDING_RECEIPT_KIND],
        authors: [owner.relay],
        "#d": [pubkey],
        limit: 1,
        consistency: "strong",
      },
    ],
    signal,
  );
  const event = events.reduce<RelayEvent | undefined>(newer, undefined);
  if (!event || activeGroupBinding(event, owner)?.pubkey !== pubkey)
    throw new Error(
      "This agent no longer has a verified active binding to the group.",
    );
  signal.throwIfAborted();
  await session.memberAdditions.add(channelId, pubkey);
}
