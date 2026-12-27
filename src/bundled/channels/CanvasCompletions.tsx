import { ComposerCompletions } from "../../features/conversation/ComposerCompletions";
import type {
  ComposerCompletion,
  ComposerCompletionProps,
  CompletionContext,
  ContributionReader,
} from "../../features/conversation/contracts";
import type { HostDocumentEditorProps } from "../../features/messages/DocumentEditor";
import { profileTarget } from "../../features/profiles/target";
import { scanMarkdown } from "../../features/relay/message-content";
import { bundledContribution } from "../../plugins/provenance";
import { MentionCompletion } from "../mentions/MentionCompletion";
import { mentionQuery, quietMentionQuery } from "../mentions/mention-query";
import { ChannelCompletion } from "./ChannelCompletion";
import { channelQuery } from "./channel-query";

function Profiles(props: ComposerCompletionProps) {
  return <MentionCompletion {...props} referenceOnly />;
}

// Canvas advertises only reference pickers, never third-party composer edits,
// teams, or actions that change a chat's recipients or workspace.
const providers = [
  {
    id: "channel",
    title: "Channel",
    style: "channel",
    match: ({ text, start }) => channelQuery(text, start),
    component: ChannelCompletion,
    pluginId: "buzz.channels",
    key: "canvas/channel",
    revision: "canvas",
  },
  {
    id: "profile",
    title: "Profile",
    style: "mention",
    match: ({ text, start }) =>
      quietMentionQuery(text, start) ? null : mentionQuery(text, start),
    component: Profiles,
    pluginId: "buzz.mentions",
    key: "canvas/profile",
    revision: "canvas",
  },
] satisfies ReturnType<ContributionReader<ComposerCompletion>["snapshot"]>;

for (const provider of providers) bundledContribution(provider);

const registry: ContributionReader<ComposerCompletion> = {
  subscribe: () => () => {},
  snapshot: () => providers,
};

export function CanvasCompletions({
  input,
  editor,
  draft,
  ...context
}: Pick<CompletionContext, "session" | "scope" | "channelId"> &
  Parameters<NonNullable<HostDocumentEditorProps["renderCompletions"]>>[0]) {
  return (
    <ComposerCompletions
      {...context}
      registry={registry}
      usage="document"
      input={input}
      editor={editor}
      resolved={draft}
      replace={(edit, query, observation) => {
        const field = input.current;
        if (!field || !editor.valid(observation)) return false;
        if (edit.mention) {
          const href = profileTarget(edit.mention.pubkey);
          return (
            !!href && field.insertLink(`@${edit.mention.name}`, href, query)
          );
        }
        if (!edit.text) return false;
        // ChannelCompletion writes one escaped Markdown link for messages;
        // here the rich editor owns its label and serializes that same link.
        const link = scanMarkdown(edit.text).links[0];
        return (
          !!link?.url &&
          !!link.children?.length &&
          field.insertLink(
            link.children.map((node) => node.value ?? "").join(""),
            link.url,
            query,
          )
        );
      }}
    />
  );
}
