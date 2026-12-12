import { parseBuzzLink } from "../navigation/buzz-links";
import type { Navigation } from "../navigation/controller";
import { soloDraftTarget } from "../channel-navigation/routes";
import { readView, writeView } from "../../shared/view-state";

/** One unsent shortcut; the link itself is ordinary editable message content. */
export type LinkedChat = {
  channelId: string;
  link: string;
};
export function readLinkedChat(
  scope: string,
  key: string,
): LinkedChat | undefined {
  const value = readView<Partial<LinkedChat> | null>(scope, key, null);
  if (
    !value ||
    typeof value.link !== "string" ||
    typeof value.channelId !== "string"
  )
    return;
  const target = parseBuzzLink(value.link);
  const channelId =
    target?.format === "legacy" ? target.channelId : docChannel(target, scope);
  if (channelId !== value.channelId) return;
  return value as LinkedChat;
}
/** A bundled Docs link in this community: its storage channel is the source. */
function docChannel(target: ReturnType<typeof parseBuzzLink>, scope: string) {
  if (
    target?.format !== "plugin" ||
    target.pluginId !== "buzz.docs" ||
    target.pageId !== "docs" ||
    target.params?.view !== "doc" ||
    target.params.community !== scope.replace(/:[0-9a-f]{64}$/, "")
  )
    return;
  return target.params.channel;
}
export const linkedDraftKey = (id: string) => `solo:linked:${id}`;
/** One draft per source: starting again from it returns to the unsent prompt
 * instead of stranding it under a fresh key. */
export async function linkedDraftId(source: LinkedChat) {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${source.channelId}\n${source.link}`),
    ),
  );
  const hex = [...digest.slice(0, 16)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Saves `source` as an unsent draft and opens it, with `agent` when given.
 * `owned` is the navigation attempt the start began in: once another
 * navigation wins, the visit is over, so its draft isn't saved or opened and
 * its errors aren't reported. */
export async function openLinkedChat(
  scope: string,
  navigation: Navigation,
  source: LinkedChat,
  agent?: string,
  owned = navigation.snapshot().attempt.id,
): Promise<"opened" | "cancelled" | "superseded"> {
  const current = () => navigation.snapshot().attempt.id === owned;
  try {
    if (!current()) return "superseded";
    const id = await linkedDraftId(source);
    if (!current()) return "superseded";
    if (!writeView(scope, linkedDraftKey(id), source))
      throw new Error(
        "Your new chat draft couldn’t be saved. Nothing was created.",
      );
    const opening = navigation.open(
      soloDraftTarget(scope, { linked: id, ...(agent ? { agent } : {}) }),
    );
    owned = navigation.snapshot().attempt.id;
    const result = await opening;
    if (result.status === "failed")
      throw new Error("The Solo chat couldn’t open. Try again.");
    return result.status;
  } catch (error) {
    if (current()) throw error;
    return "superseded";
  }
}
