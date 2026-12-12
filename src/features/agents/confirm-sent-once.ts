import type { Context } from "@deepseek-ai/cordis";
import { isIssuedOwner } from "../../plugins/provenance";
import type { RelaySnapshot } from "../relay/service";
import type { AgentsNative } from "./native";
import type { ConfirmSentOnceInput, ConfirmSentOnceReceipt } from "./types";

const unconfirmed = Object.freeze({ status: "unconfirmed" } as const);

function joined(snapshot: RelaySnapshot, id: string) {
  const roster = snapshot.session.channels.list();
  if (roster.status !== "ready") return false;
  const channel = roster.channels.find((channel) => channel.id === id);
  return (
    channel && !channel.cached && !channel.pending && !channel.metadataPending
  );
}

export async function confirmSentOnce(
  ctx: Context,
  read: AgentsNative["confirmSentOnce"],
  input: ConfirmSentOnceInput,
): Promise<ConfirmSentOnceReceipt> {
  const requested = Object.freeze({ ...input });
  const scope = currentScope(ctx, requested.channelId);
  if (!read || !scope) return unconfirmed;

  let ended = false;
  const release = ctx.effect(() => () => {
    ended = true;
  });
  try {
    const eventId = await read(scope.viewer, requested);
    if (ended || !matchesScope(scope, currentScope(ctx, requested.channelId)))
      return unconfirmed;
    return eventId && /^[0-9a-f]{64}$/.test(eventId)
      ? { status: "confirmed", eventId }
      : unconfirmed;
  } catch {
    return unconfirmed;
  } finally {
    release();
  }
}

function currentScope(ctx: Context, channelId: string) {
  const owner = ctx.pluginOwner;
  if (!owner || !isIssuedOwner(owner)) return;
  if (!ctx.pluginStatus.isActive(owner.id, owner.revision)) return;
  const snapshot = ctx.relay.snapshot();
  if (snapshot.status !== "ready" || !joined(snapshot, channelId)) return;
  const { viewer, origin } = snapshot;
  if (!viewer || !origin) return;
  return { owner, snapshot, viewer: { viewer, community: origin } };
}

type Scope = NonNullable<ReturnType<typeof currentScope>>;

function matchesScope(before: Scope, current: Scope | undefined) {
  if (!current || current.owner !== before.owner) return false;
  const previous = before.snapshot;
  const next = current.snapshot;
  return (
    next.generation === previous.generation &&
    next.session === previous.session &&
    next.viewer === previous.viewer &&
    next.origin === previous.origin
  );
}
