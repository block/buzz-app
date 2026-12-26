// `mark_read`: an agent running here marks one message read for its owner once
// they have answered it.
import { parseBuzzLink } from "../features/navigation/buzz-links";
import type { BuzzClient, Context } from "./client";
import { OWNER_REQUEST_SCHEMA, requireOwnerRequest } from "./owner-request";
import { TOOL_TITLES } from "./tool-titles";
import type { Tool } from "./tools";

export const MARK_READ_TOOL: Tool = {
  name: "mark_read",
  title: TOOL_TITLES.mark_read,
  description:
    "Mark one message read for your owner. Other messages stay unchanged.\nUse after your owner answers something you brought them, or when they ask. You must be able to read its channel and your owner must belong to it. read means only that message was marked read. The conversation may still show unread in the sidebar or Activity. Do not tell your owner the conversation was cleared. kept_unread means your owner marked the message unread and it stayed unread. Do not retry either status.",
  inputSchema: {
    type: "object",
    properties: {
      message_url: {
        type: "string",
        description: "A Buzz message link in this community.",
      },
      request: {
        ...OWNER_REQUEST_SCHEMA,
        description: `${OWNER_REQUEST_SCHEMA.description} It must be at least as recent as the message being marked read.`,
      },
    },
    required: ["message_url", "request"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false },
};

/** Runs `mark_read` as `client`. A throw is a tool error. */
export async function callMarkReadTool(
  client: BuzzClient,
  context: Context,
  args: Readonly<Record<string, unknown>>,
): Promise<string> {
  const extra = Object.keys(args).filter(
    (arg) => !Object.hasOwn(MARK_READ_TOOL.inputSchema.properties, arg),
  );
  if (extra.length)
    throw new Error(`${extra.join(", ")} cannot be used with mark_read.`);
  const { markRead, owner } = client;
  if (!markRead || !owner || context.hosted)
    throw new Error("Messages can't be marked read from this connection.");
  const request = await requireOwnerRequest(
    client,
    context,
    args.request,
    "Mark messages read from a conversation.",
  );

  const link =
    typeof args.message_url === "string"
      ? parseBuzzLink(args.message_url, client.communityOrigin)
      : null;
  if (link?.format !== "legacy" || !link.messageId)
    throw new Error("message_url must be a Buzz message link.");
  const status = await markRead({
    channelId: link.channelId,
    messageId: link.messageId,
    answeredAt: request.created_at,
  });
  return JSON.stringify({ status });
}
