import type { PluginModule } from "../../plugins/api";
import type { PanelOpening, PanelProps } from "../../features/panels/service";
import {
  profilePanelKey,
  profileActivityViewKey,
  transcriptAddress,
} from "../../features/profiles/target";
import { AgentTranscriptPanel, askedTranscript } from "./AgentTranscriptPanel";
import { ProfilePanel, type PersonProfileInfoContent } from "./ProfilePanel";

export const inject = [
  "panels",
  "relay",
  "navigation",
  "agents",
  "communityReader",
  "conversation",
];
export const apply: PluginModule["apply"] = (ctx) => {
  ctx.panels.register({
    id: "profile",
    title: "Profile",
    matches: (target) =>
      !!profilePanelKey(target) || !!profileActivityViewKey(target),
    component: Object.assign(
      (props: PanelProps & PersonProfileInfoContent) => (
        <ProfilePanel
          {...props}
          relay={ctx.relay}
          navigation={ctx.navigation}
          agents={ctx.agents}
          communities={ctx.communityReader}
          linkRenderers={ctx.conversation.links}
        />
      ),
      {
        supportsPersonInfoContent: true,
        askedTranscript: (opening: PanelOpening) =>
          askedTranscript(ctx.agents, ctx.relay, opening),
      },
    ),
  });
  // A tab beside its conversation, which stays until closed and can move
  // between panes, so it is never a dialog over the view.
  ctx.panels.register({
    id: "transcript",
    title: "Transcript",
    keepOpen: true,
    addressable: true,
    inline: false,
    matches: (target) => !!transcriptAddress(target),
    component: (props: PanelProps) => (
      <AgentTranscriptPanel
        {...props}
        relay={ctx.relay}
        navigation={ctx.navigation}
        agents={ctx.agents}
      />
    ),
  });
};
