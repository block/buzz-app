import type { CSSProperties } from "react";
import { MessageBody } from "../conversation/MessageBody";
import type { ConversationExtensions } from "../conversation/contracts";
import type { ChannelMessage, Profile } from "../relay/contracts";
import type { RelaySession } from "../relay/session";
import { MessageMarkdown } from "./MessageMarkdown";
import { useReferenceDirectory } from "./ReferenceText";
import styles from "./PluginMessageBody.module.css";

/** A message's body alone, as its row would draw it, for plugin surfaces
 * such as table cells: no avatar, byline, bubble, actions or reactions. */
export type MessageBodyProps = {
  row: ChannelMessage;
  session?: RelaySession | undefined;
  scope?: string | undefined;
  participantProfiles?: ReadonlyMap<string, Profile> | undefined;
  media(url: string, size?: "small"): string | undefined;
  onOpenLink(url: string): boolean;
  canOpenLink?: ((target: string) => boolean) | undefined;
  /** Clamps the body to this many lines; omitted shows all of it. */
  lines?: number | undefined;
};

export function PluginMessageBody({
  row,
  session,
  scope,
  participantProfiles,
  media,
  onOpenLink,
  canOpenLink,
  lines,
  extensions,
}: MessageBodyProps & { extensions: ConversationExtensions }) {
  const directory = useReferenceDirectory(session, participantProfiles);
  const markdown = (
    <MessageMarkdown
      row={row}
      directory={directory}
      session={session}
      scope={scope}
      extensions={extensions}
      media={media}
      onOpenLink={onOpenLink}
      canOpenLink={canOpenLink}
      participantProfiles={participantProfiles}
    />
  );
  const clamp =
    lines && lines > 0
      ? ({ "--message-body-lines": Math.floor(lines) } as CSSProperties)
      : undefined;
  return (
    <div className={clamp ? styles.clamped : undefined} style={clamp}>
      {extensions.messages ? (
        <MessageBody registry={extensions.messages} message={row}>
          {markdown}
        </MessageBody>
      ) : (
        markdown
      )}
    </div>
  );
}
