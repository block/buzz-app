import type { CSSProperties } from "react";
import { MessageBody } from "../conversation/MessageBody";
import type { ConversationExtensions } from "../conversation/contracts";
import { MessageMarkdown } from "./MessageMarkdown";
import type { MessageRowProps } from "./MessageRow";
import { useReferenceDirectory } from "./ReferenceText";

/** A message's body alone, as its row would draw it, for plugin surfaces
 * such as table cells: no avatar, byline, bubble, actions or reactions. */
export type MessageBodyProps = Pick<
  MessageRowProps,
  | "row"
  | "session"
  | "scope"
  | "participantProfiles"
  | "media"
  | "onOpenLink"
  | "canOpenLink"
> & {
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
  // The legacy box model is the one every engine clamps across block children.
  const clamp: CSSProperties | undefined =
    lines && lines > 0
      ? {
          display: "-webkit-box",
          WebkitBoxOrient: "vertical",
          WebkitLineClamp: Math.floor(lines),
          overflow: "hidden",
        }
      : undefined;
  return (
    <div style={clamp}>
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
