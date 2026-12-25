import type { PageNavigation } from "../navigation/service";
import { relayPartition } from "../relay/partition";
import { readView, viewRevision, writeView } from "../../shared/view-state";
import { attachmentDraftCount } from "./attachment-draft";
import type { ComposerSession } from "./composer-session";
import {
  hasDraftContent,
  mentionDraft,
  type MentionDraft,
} from "./mention-draft";
import { threadDraftKey } from "./reply-target";

/** Visit position key: this visit already applied its link draft. */
const SEEDED = "link-draft-seeded";

/** Apply a `buzz://message` link's draft to the thread it opened, once per
 * visit: the text becomes that thread's saved composer draft when the draft
 * is empty, so a link never replaces what someone wrote and never sends.
 * `scope` is the thread's own partition, `messageId` the message it was asked
 * to open and `rootId` that message's resolved root; a link bound to another
 * community, viewer, channel or message is ignored. `tags` are the agents the
 * empty reply box would tag itself: the text follows them, so the reply still
 * notifies them. The draft then leaves the visit's address, which names the
 * thread so the visit stays on it. */
export function applyLinkDraft(
  navigation: PageNavigation,
  session: ComposerSession,
  scope: string,
  channelId: string,
  messageId: string,
  rootId: string,
  tags: MentionDraft,
) {
  const target = navigation.target;
  if (
    target.kind !== "conversation" ||
    target.draft === undefined ||
    target.channelId !== channelId ||
    target.messageId !== messageId ||
    relayPartition(target.scope.communityOrigin, target.scope.viewer) !== scope
  )
    return;
  if (!navigation.position(SEEDED)) {
    const key = threadDraftKey(channelId, rootId);
    // Unreadable storage could hide a saved draft; leave it alone. A failed
    // save keeps the draft in the address, so the next open tries again.
    if (
      viewRevision(scope, key) !== undefined &&
      !hasDraftContent(
        mentionDraft(readView<unknown>(scope, key, "")),
        attachmentDraftCount(session, `${scope}:${key}`),
      ) &&
      !writeView(
        scope,
        key,
        tags.recipients.length
          ? { text: tags.text + target.draft, recipients: tags.recipients }
          : target.draft,
      )
    )
      return;
    navigation.savePosition(SEEDED, true);
  }
  // Without its draft, a top-level message with no replies would be placed
  // in the timeline again; naming its thread keeps the reply box open.
  const { draft: _draft, ...address } = target;
  navigation.resolve({ ...address, threadRootId: rootId });
}
