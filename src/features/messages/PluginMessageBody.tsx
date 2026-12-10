import type { CSSProperties } from "react";
import { MessageBody } from "../conversation/MessageBody";
import type { ConversationExtensions } from "../conversation/contracts";
import { TargetOpenerProvider } from "../conversation/opener";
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
  /** True while this body's message renderer has failed and the host
   * Markdown shows instead, false once that card unmounts. Inline and link
   * renderers don't report. A caller that lists attachments beside the body
   * lists the ones the renderer claims again while it has failed, as a
   * message row does. */
  onFailedChange?: ((failed: boolean) => void) | undefined;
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
  onFailedChange,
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
  // Line clamping skips tables, code blocks and plugin cards, so the height is
  // capped as well: the lines of message text and the body's top margin.
  // Messages.module.css drops the gaps between blocks so the cap holds them.
  const clamp: CSSProperties | undefined =
    lines && lines > 0
      ? {
          display: "-webkit-box",
          WebkitBoxOrient: "vertical",
          WebkitLineClamp: Math.floor(lines),
          maxHeight: `calc(${Math.floor(lines)} * var(--text-message) * var(--text-message--line-height) + var(--space-1))`,
          overflow: "hidden",
        }
      : undefined;
  // Message and inline renderers open targets through the same callbacks as
  // the body's links, as they do in a message row.
  return (
    <TargetOpenerProvider canOpen={canOpenLink} open={onOpenLink}>
      <div style={clamp} data-clamped={clamp ? "" : undefined}>
        {extensions.messages ? (
          <MessageBody
            registry={extensions.messages}
            message={row}
            onFailedChange={(_renderer, failed) => onFailedChange?.(failed)}
          >
            {markdown}
          </MessageBody>
        ) : (
          markdown
        )}
      </div>
    </TargetOpenerProvider>
  );
}
