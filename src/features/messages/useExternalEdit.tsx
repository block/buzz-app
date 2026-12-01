import { useLayoutEffect, useRef, useState } from "react";
import type {
  ExternalEditOptions,
  ExternalEditSession,
} from "../conversation/contracts";
import {
  holdsShortcutGesture,
  spendShortcutGesture,
} from "../shortcuts/gesture";
import { Button } from "../../shared/design-system/ui/Button";
import type { ComposerSession } from "./composer-session";
import type { MentionDraft, MentionRecipient } from "./mention-draft";
import { MessageMarkdown } from "./MessageMarkdown";
import { useReferenceDirectory } from "./ReferenceText";
import type { ConversationExtensions } from "../conversation/contracts";
import styles from "./Messages.module.css";

const MAX_PREVIEW = 1_000_000;

export type ExternalEditComposer = Readonly<{
  /** The draft body as Markdown, or why it can't be lent. */
  lend(): { body: string; recipients: readonly MentionRecipient[] } | string;
  /** The body as a draft, or why the composer can't take it. */
  prepare(
    markdown: string,
    recipients: readonly MentionRecipient[],
  ): MentionDraft | string;
  /** Replace the body, as one undo step. */
  write(draft: MentionDraft): void;
  focused(): boolean;
  /** Give the composer back its focus once it's shown again. */
  refocus(): void;
}>;

/** The host side of a session: the plugin gets `session`; its tool's owner
 * revokes it when the tool goes away. */
export type HostExternalEdit = Readonly<{
  session: ExternalEditSession;
  revoke(): void;
}>;

type Open = {
  label: string;
  plugin: string;
  preview: string;
  onEnd: ExternalEditOptions["onEnd"];
};

const cleanLabel = (label: string) =>
  label
    .replace(/\p{C}+/gu, " ")
    .trim()
    .slice(0, 120) || "Being edited outside Buzz";
const sameLent = (
  a: ReturnType<ExternalEditComposer["lend"]>,
  b: Exclude<ReturnType<ExternalEditComposer["lend"]>, string>,
) =>
  typeof a !== "string" &&
  a.body === b.body &&
  JSON.stringify(a.recipients) === JSON.stringify(b.recipients);

/** The draft lent to an outside editor. While it's open the composer shows
 * a read-only preview and a Cancel button; only `commit` writes, once. */
export function useExternalEdit(
  composer: ExternalEditComposer,
  /** The composer can't be edited now; an open session is revoked. */
  blocked: boolean,
  /** Where the draft goes; a change revokes an open session. Some composers
   * are reused across conversations rather than remounted. */
  destination: string,
) {
  const [open, setOpen] = useState<Open>();
  const current = useRef<Open>(undefined);
  const latest = useRef(composer);
  latest.current = composer;
  const isBlocked = useRef(blocked);
  isBlocked.current = blocked;
  const live = useRef(false);
  const refocus = useRef(false);

  const tell = (session: Open, reason: "user" | "revoked") =>
    queueMicrotask(() => {
      try {
        session.onEnd(reason);
      } catch (error) {
        console.error("External edit onEnd failed", error);
      }
    });
  /** Ends `session`; the composer takes focus back once it's shown. */
  const close = (session: Open, focus: boolean) => {
    if (current.current !== session) return false;
    current.current = undefined;
    refocus.current = focus;
    if (live.current) setOpen(undefined);
    return true;
  };
  const revoke = (session = current.current) => {
    if (session && close(session, false)) tell(session, "revoked");
  };
  const revokeRef = useRef(revoke);
  revokeRef.current = revoke;

  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      revokeRef.current();
    };
  }, []);
  useLayoutEffect(() => {
    if (blocked) revokeRef.current();
  }, [blocked]);
  const shownIn = useRef(destination);
  useLayoutEffect(() => {
    if (shownIn.current === destination) return;
    shownIn.current = destination;
    revokeRef.current();
  });
  // The editor is hidden while a session is open, so focus waits for it.
  useLayoutEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    latest.current.refocus();
  }, [open]);

  function begin(
    options: ExternalEditOptions,
    pluginId: string,
    plugin: string,
  ): HostExternalEdit | string {
    // Without the user's key press, refuse before reading anything.
    if (!holdsShortcutGesture(pluginId))
      return "Open the editor with the plugin's shortcut.";
    if (!live.current || isBlocked.current)
      return "The message can't be edited right now.";
    if (current.current) return "The draft is already being edited.";
    if (
      !options ||
      typeof options.label !== "string" ||
      typeof options.onEnd !== "function"
    )
      return "externalEdit needs a label and onEnd.";
    if (!latest.current.focused()) return "Focus the composer first.";
    const lent = latest.current.lend();
    if (typeof lent === "string") return lent;
    spendShortcutGesture(pluginId);
    const session: Open = {
      label: cleanLabel(options.label),
      plugin: cleanLabel(plugin),
      preview: lent.body,
      onEnd: options.onEnd,
    };
    current.current = session;
    setOpen({ ...session });
    const view = () => {
      if (current.current === session) setOpen({ ...session });
    };
    return {
      revoke: () => revoke(session),
      session: Object.freeze({
        body: lent.body,
        show(markdown: string) {
          if (
            current.current !== session ||
            typeof markdown !== "string" ||
            markdown.length > MAX_PREVIEW
          )
            return false;
          session.preview = markdown;
          view();
          return true;
        },
        relabel(label: string) {
          if (current.current !== session || typeof label !== "string")
            return false;
          session.label = cleanLabel(label);
          view();
          return true;
        },
        commit(markdown: string) {
          if (current.current !== session)
            return "The external edit has ended.";
          if (typeof markdown !== "string") return "Expected Markdown text.";
          // The draft may have changed meanwhile, from another window say.
          if (!sameLent(latest.current.lend(), lent))
            return "The draft changed while it was out in the editor.";
          // Nothing to write: a save would still re-flow chat cards into
          // the text, so leave the draft exactly as it was.
          if (markdown === lent.body) {
            close(session, true);
            return true as const;
          }
          const next = latest.current.prepare(markdown, lent.recipients);
          if (typeof next === "string") return next;
          close(session, true);
          latest.current.write(next);
          return true as const;
        },
        cancel() {
          close(session, true);
        },
      }),
    };
  }

  /** The user's Cancel: the plugin stops its editor. */
  const cancel = () => {
    const session = current.current;
    if (session && close(session, true)) tell(session, "user");
  };

  return {
    begin,
    editing: !!open,
    isEditing: () => !!current.current,
    label: open?.label,
    plugin: open?.plugin,
    preview: open?.preview,
    cancel,
  };
}

/** The draft as the outside editor last saved it, drawn like a sent message. */
export function ExternalEditPreview({
  markdown,
  session,
  scope,
  channelId,
  extensions,
}: {
  markdown: string;
  session: ComposerSession;
  scope: string;
  channelId: string;
  extensions: ConversationExtensions | undefined;
}) {
  const directory = useReferenceDirectory(session);
  return (
    <div className={styles.externalEditPreview}>
      <MessageMarkdown
        row={{
          id: "composer-external-edit",
          authorId: "",
          createdAt: 0,
          channelId,
          content: markdown,
          mentions: [],
          emoji: [],
          participants: [],
          attachments: [],
          reactions: [],
          replyCount: 0,
        }}
        directory={directory}
        session={session}
        scope={scope}
        extensions={extensions}
        media={session.media}
        onOpenLink={() => false}
        interactive={false}
      />
    </div>
  );
}

/** The action row while a session is open: what is editing, and Cancel. */
export function ExternalEditBar({
  label,
  plugin,
  cancel,
}: {
  label: string;
  /** Who set `label`, so a plugin's text never reads as Buzz's own. */
  plugin: string;
  cancel(): void;
}) {
  return (
    <div className={styles.externalEditBar} role="status">
      <span className={styles.externalEditLabel}>{label}</span>
      <span className={styles.externalEditPlugin}>{plugin}</span>
      <Button variant="subtle" size="sm" onClick={cancel}>
        Cancel
      </Button>
    </div>
  );
}
