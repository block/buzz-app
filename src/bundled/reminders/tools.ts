import type { AddedTool } from "../../buzz-mcp/session-tools";
import { parseBuzzLink } from "../../features/navigation/buzz-links";
import { messagePreview } from "../../features/notifications/content";
import { channelVisibility } from "../../features/relay/channel-details-protocol";
import { exactLifecycleTag } from "../../features/relay/channel-lifecycle-protocol";
import { hasEventProof, type RelayEvent } from "../../features/relay/events";
import { channelRowChannel } from "../../features/relay/membership";
import type { RelayData } from "../../features/relay/service";

const NOTE_LIMIT = 4096;
const MAX_DUE_AT = 253_402_300_799; // Last second of year 9999.
const privateChatRequired =
  "Save reminders from a private conversation with only you and your owner.";

export function reminderCreateTool(
  relayFor: (agent: string) => RelayData | undefined,
): AddedTool {
  return {
    name: "reminder_create",
    description:
      "Save a reminder in your owner's Buzz Reminders when they ask. Run it in a private conversation with just your owner. Give a note, a Buzz message link you can both read in this community, or both. Use one call per item. The reminder is saved now and comes due at due_at. After an uncertain result, have your owner check Reminders before retrying.",
    inputSchema: {
      type: "object",
      properties: {
        due_at: {
          type: "integer",
          minimum: 1,
          maximum: MAX_DUE_AT,
          description:
            "Due time in Unix seconds, using the owner's time zone to convert local times.",
        },
        note: { type: "string", maxLength: NOTE_LIMIT },
        message_url: {
          type: "string",
          description: "A Buzz message link in this community.",
        },
      },
      required: ["due_at"],
      anyOf: [{ required: ["note"] }, { required: ["message_url"] }],
      additionalProperties: false,
    },
    async call(client, { channel }, args) {
      const { owner, relayAuthor, signal } = client;
      if (!owner || !relayAuthor || !channel)
        throw new Error(privateChatRequired);
      const { due_at: dueAt, note, message_url: messageUrl } = args;
      if (
        typeof dueAt !== "number" ||
        !Number.isSafeInteger(dueAt) ||
        dueAt <= Math.floor(Date.now() / 1000) ||
        dueAt > MAX_DUE_AT
      )
        throw new Error("due_at must be a future time in Unix seconds.");
      if (
        note !== undefined &&
        (typeof note !== "string" || note.length > NOTE_LIMIT)
      )
        throw new Error("note must be at most 4096 characters.");
      const link =
        typeof messageUrl === "string" ? parseBuzzLink(messageUrl) : null;
      if (
        messageUrl !== undefined &&
        (link?.format !== "legacy" || !link.messageId)
      )
        throw new Error("message_url must be a Buzz message link.");
      const message =
        link?.format === "legacy" && link.messageId ? link : undefined;
      if (!message && !note?.trim())
        throw new Error("Provide a note or a Buzz message link.");

      const current = () => relayFor(client.key)?.snapshot();
      const connection = current();
      const session = connection?.session;
      if (
        connection?.status !== "ready" ||
        connection.viewer !== owner ||
        session?.relayAuthor !== relayAuthor ||
        !session.reminders ||
        !session.snapshotRead
      )
        throw new Error(
          "Reminders need your owner's connected Buzz community.",
        );

      const read = session.snapshotRead;
      const channelRecord = async (kind: number, id: string) => {
        const [record] = await read(
          [
            {
              kinds: [kind],
              authors: [relayAuthor],
              "#d": [id],
              limit: 1,
              consistency: "strong",
            },
          ],
          { signal },
        );
        return record &&
          hasEventProof(record) &&
          record.kind === kind &&
          record.pubkey === relayAuthor &&
          exactLifecycleTag(record, "d") === id
          ? record
          : undefined;
      };
      const [metadata, roster] = await Promise.all([
        channelRecord(39000, channel),
        channelRecord(39002, channel),
      ]);
      const members = rosterMembers(roster);
      if (
        !metadata ||
        channelVisibility(metadata) !== "private" ||
        members.size !== 2 ||
        !members.has(owner) ||
        !members.has(client.pubkey)
      )
        throw new Error(privateChatRequired);

      let target: Parameters<typeof session.reminders.create>[0];
      if (message) {
        const { messageId, channelId } = message;
        const linkedMembers =
          channelId === channel
            ? members
            : rosterMembers(await channelRecord(39002, channelId));
        if (!linkedMembers.has(owner))
          throw new Error("Your owner cannot access that message's channel.");
        const [linked] = await client.query(
          [{ kinds: [9], ids: [messageId], "#h": [channelId], limit: 1 }],
          { signal },
        );
        const event = linked as RelayEvent | undefined;
        if (
          !event ||
          !hasEventProof(event) ||
          event.id !== messageId ||
          event.kind !== 9 ||
          channelRowChannel(event) !== channelId
        )
          throw new Error("That message could not be read in this community.");
        target = {
          eventId: event.id,
          channelId,
          preview: messagePreview(event.content),
          authorPubkey: event.pubkey,
        };
      }

      signal?.throwIfAborted();
      const latest = current();
      if (
        latest?.status !== "ready" ||
        latest.session !== session ||
        latest.viewer !== owner
      )
        throw new Error(
          "The owner's Buzz community changed. Ask in the current chat and try again.",
        );
      const id = await session.reminders.create(
        target,
        dueAt,
        note,
        undefined,
        signal,
      );
      return JSON.stringify({ id, due_at: dueAt, status: "saved" });
    },
  };
}

function rosterMembers(roster: RelayEvent | undefined) {
  return new Set(
    roster?.tags.filter(([tag]) => tag === "p").map(([, member]) => member),
  );
}
