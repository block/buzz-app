import { useState } from "react";
import type { Navigation } from "../../features/navigation/controller";
import { openLinkedChat } from "../../features/solo/linked-chat";
import { MenuItem } from "../../shared/design-system/ui/Menu";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { docUrl, type Doc } from "./model";
import type { DocsWorkspace } from "./workspace";

/** Doc actions → Start Solo chat: an unsent Solo draft holding the doc's link.
 * The draft says when an agent it addresses can't open the doc, and shares it
 * on Send if you switch that on. */
export function DocStartChatItem({
  doc,
  workspace,
  navigator,
}: {
  doc: Doc | undefined;
  workspace: DocsWorkspace;
  navigator: Navigation | undefined;
}) {
  const notify = useToastNotification();
  const [busy, setBusy] = useState(false);
  if (!navigator || !doc || doc.deleted) return null;
  const { session } = workspace;
  const community = session.scope.replace(/:[0-9a-f]{64}$/, "");
  const start = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await openLinkedChat(session.scope, navigator, {
        channelId: doc.channel,
        link: docUrl(doc, community),
      });
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <MenuItem disabled={busy} onClick={() => void start()}>
      Start Solo chat
    </MenuItem>
  );
}
