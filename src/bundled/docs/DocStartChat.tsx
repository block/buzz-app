import { useState } from "react";
import type { Navigation } from "../../features/navigation/controller";
import { useAgentChoices } from "../../features/agents/use-choices";
import {
  useDefaultAgent,
  useSavedAgentState,
} from "../../features/solo/default-agent";
import { openLinkedChat } from "../../features/solo/linked-chat";
import { ChatCircleIcon } from "../../shared/design-system/icons";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Button } from "../../shared/design-system/ui/Button";
import { MenuIcon, MenuItem } from "../../shared/design-system/ui/Menu";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { docUrl, independentDocStorage, type Doc } from "./model";
import type { DocsWorkspace } from "./workspace";

type Question = {
  agent: string;
  name: string;
  canGrant: boolean;
  owned: string;
};

/** Doc actions → Start Solo chat: an unsent Solo draft holding the doc's link,
 * started with the agent a new chat would use, normally Bestie. The agent
 * reads the doc as itself, so it must be a member; a manager is asked before
 * it's added, and nobody else can add it. */
export function useDocStartChat({
  doc,
  workspace,
  navigator,
}: {
  doc: Doc | undefined;
  workspace: DocsWorkspace;
  navigator: Navigation | undefined;
}) {
  const { session } = workspace;
  const saved = useSavedAgentState(session, session.scope);
  const choices = useAgentChoices(session, true, true);
  // The same pick Solo makes, so access is checked for the agent the chat
  // actually starts with, never one still loading or archived.
  const agent = useDefaultAgent(session, session.scope);
  const ready = saved.read && choices.complete && !choices.pending;
  const notify = useToastNotification();
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<Question>();
  const community = session.scope.replace(/:[0-9a-f]{64}$/, "");

  async function run(owned: string, step: () => Promise<unknown>) {
    if (busy || !navigator) return;
    setBusy(true);
    try {
      await step();
    } catch (error) {
      if (navigator.snapshot().attempt.id === owned)
        notify(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setBusy(false);
    }
  }
  const open = (owned: string, pubkey: string | undefined) =>
    navigator && doc
      ? openLinkedChat(
          session.scope,
          navigator,
          { channelId: doc.channel, link: docUrl(doc, community) },
          pubkey,
          owned,
        )
      : undefined;
  const start = () => {
    if (!navigator || !doc) return;
    const owned = navigator.snapshot().attempt.id;
    void run(owned, async () => {
      if (!agent) return open(owned, undefined);
      const state = await workspace.sharing(doc.channel);
      if (navigator.snapshot().attempt.id !== owned) return;
      if (!state.private || state.authority.roles[agent.pubkey])
        return open(owned, agent.pubkey);
      setQuestion({
        agent: agent.pubkey,
        name: agent.name,
        canGrant:
          state.authority.canManage &&
          independentDocStorage(doc, state.metadata),
        owned,
      });
    });
  };
  const answer = (access: "read" | "edit" | undefined) => {
    const asked = question;
    setQuestion(undefined);
    if (!asked || !doc) return;
    void run(asked.owned, async () => {
      if (access)
        await workspace.setMember(doc, asked.agent, access, undefined, {
          expectedRole: "absent",
        });
      return open(asked.owned, asked.agent);
    });
  };

  const menuItem =
    navigator && doc && !doc.deleted ? (
      <MenuItem disabled={busy || !ready} onClick={start}>
        <MenuIcon>
          <ChatCircleIcon size={16} aria-hidden="true" />
        </MenuIcon>
        Start Solo chat
      </MenuItem>
    ) : null;
  const dialog = question ? (
    <AlertDialog
      title={
        question.canGrant
          ? `Let ${question.name} read this doc?`
          : `${question.name} can’t read this doc yet`
      }
      description={
        question.canGrant
          ? `${question.name} opens docs as itself, so it needs access. You can change its access later in Share doc.`
          : `Only the doc’s owner or admins can give ${question.name} access. The chat starts with the doc’s link, and ${question.name} will say if it can’t open it.`
      }
      onClose={() => setQuestion(undefined)}
      actions={
        <>
          <Button variant="ghost" onClick={() => setQuestion(undefined)}>
            Cancel
          </Button>
          {question.canGrant ? (
            <>
              <Button variant="subtle" onClick={() => answer("edit")}>
                Allow editing
              </Button>
              <Button variant="prominent" onClick={() => answer("read")}>
                Allow reading
              </Button>
            </>
          ) : (
            <Button variant="prominent" onClick={() => answer(undefined)}>
              Start chat anyway
            </Button>
          )}
        </>
      }
    />
  ) : null;
  return { menuItem, dialog };
}
