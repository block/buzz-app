import { relayedSource } from "../features/agent-harness/turn-records";
import { hasEventProof, type RelayEvent } from "../features/relay/events";
import type { BuzzClient, BuzzEvent, Context } from "./client";
import { inCallingConversation } from "./tools";

export const OWNER_REQUEST_SCHEMA = {
  type: "string",
  description: "ID of your owner's answer or request in this conversation.",
} as const;

/**
 * Proves the owner wrote this message in the calling conversation, excluding
 * agent messages posted through the owner's account. It cannot prove the owner
 * asked for this action. Hard-to-undo actions still need explicit approval.
 * Check before looking up the target so refusals reveal nothing about it.
 */
export async function requireOwnerRequest(
  client: BuzzClient,
  context: Context,
  value: unknown,
  missingChannel = "This action requires a conversation.",
): Promise<BuzzEvent> {
  const requestId = typeof value === "string" ? value.toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(requestId))
    throw new Error("request must be a message id.");
  const here = context.channel;
  if (!here) throw new Error(missingChannel);

  const { owner } = client;
  const found = await client.query([
    { kinds: [9], ids: [requestId], "#h": [here], limit: 1 },
    { kinds: [40003], "#e": [requestId], "#h": [here], limit: 100 },
  ]);
  const request = found.find(({ id }) => id === requestId);
  if (
    request?.kind !== 9 ||
    request.pubkey !== owner ||
    !found.every((event) => hasEventProof(event as RelayEvent)) ||
    relayedSource(owner, ...found) ||
    !(await inCallingConversation(client, context, request))
  )
    throw new Error(
      "request must be a message your owner wrote in this conversation.",
    );
  return request;
}
