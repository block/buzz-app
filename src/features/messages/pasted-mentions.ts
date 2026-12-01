import type { Node as EditorNode } from "prosemirror-model";
import { scanMarkdown } from "../relay/message-content";
import { PROFILE_CACHE_BASE, profileRosterRoom } from "../relay/budget";
import { normalizeName } from "../search/person-match";
import {
  composerMarkdownContext,
  projectComposerDocument,
} from "./composer-document";
import type { ComposerSession } from "./composer-session";
import type { MentionRecipient } from "./mention-draft";
import { mentionChannel, pastedMentionRecipient } from "./mention-admission";

/** Only standalone handles in pasted prose, never existing chips, links, code,
 * quoted text or a partial handle joined to text outside the paste. */
export function pastedMentionRanges(
  doc: EditorNode,
  start: number,
  end: number,
) {
  const source = projectComposerDocument(doc);
  if (!source.draft.text.slice(start, end).includes("@")) return [];
  const context = composerMarkdownContext(doc, source);
  const { tree, tooDeep } = scanMarkdown(context.text);
  if (tooDeep) return [];
  const blocked = [...context.protected, ...source.tokens];
  const pending = [tree];
  while (pending.length) {
    const node = pending.pop();
    if (!node) continue;
    if (
      [
        "code",
        "inlineCode",
        "link",
        "linkReference",
        "image",
        "imageReference",
        "definition",
        "html",
        "blockquote",
      ].includes(node.type)
    ) {
      const from = node.position?.start.offset;
      const to = node.position?.end.offset;
      if (from !== undefined && to !== undefined)
        blocked.push({ start: from, end: to });
    } else pending.push(...(node.children ?? []));
  }
  doc.descendants((node, position) => {
    if (node.type.name !== "blockquote") return;
    blocked.push({
      start: source.source(position),
      end: source.source(position + node.nodeSize),
    });
    return false;
  });
  return [
    ...context.text.matchAll(
      /(?:^|[\s([{])@([\p{L}\p{M}\p{N}_]+(?:[.-][\p{L}\p{M}\p{N}_]+)*)/gu,
    ),
  ].flatMap((match) => {
    const name = match[1];
    if (!name) return [];
    const to = match.index + match[0].length;
    const from = to - name.length - 1;
    return from >= start &&
      to <= end &&
      !/[\p{L}\p{M}\p{N}_@/[-]/u.test(context.text[to] ?? "") &&
      !blocked.some((range) => from < range.end && to > range.start)
      ? [{ start: from, end: to, name }]
      : [];
  });
}

/** One budgeted roster read per paste, shared by every pending handle. No
 * directory searches or outside invitations: external handles are not identity
 * proof. An incomplete roster cannot establish that a name is unique. */
export async function resolvePastedMentions(
  session: ComposerSession,
  channelId: string,
  inviteAgents: boolean,
  roster?: readonly MentionRecipient[],
): Promise<ReadonlyMap<string, MentionRecipient | null>> {
  const channel = mentionChannel(session, channelId);
  const members = channel?.members;
  const result = new Map<string, MentionRecipient | null>();
  if (!channel || !members?.length || channel.archived || channel.readOnly)
    return result;
  const limit = profileRosterRoom(
    session.profiles.limit?.() ?? PROFILE_CACHE_BASE,
  );
  await session.profiles.ensure(members.slice(0, limit), "background");
  // Membership may have changed while reading. Never use an old roster to
  // decide uniqueness, or promote someone who has since left.
  const current = mentionChannel(session, channelId)?.members;
  const memberKeys = new Set(members);
  if (
    !current ||
    current.length !== members.length ||
    current.some((key) => !memberKeys.has(key))
  )
    return result;
  const profiles = session.profiles.snapshot();
  const unnamed = session.profiles.unnamed?.();
  if (members.some((key) => !profiles.has(key) && !unnamed?.has(key)))
    return result;
  for (const pubkey of members) {
    const profile = profiles.get(pubkey);
    if (!profile || profile.nameIsFallback) continue;
    const aliases = new Set(
      [profile.name, profile.verified?.username, profile.verified?.fullName]
        .filter((name): name is string => !!name)
        .map(normalizeName),
    );
    const recipient = pastedMentionRecipient(
      session,
      channelId,
      pubkey,
      inviteAgents,
      roster,
    );
    for (const name of aliases)
      result.set(name, result.has(name) ? null : recipient);
  }
  return result;
}
