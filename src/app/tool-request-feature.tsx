import type { AgentsService } from "../features/agents/service";
import type { PluginModule } from "../plugins/api";
import { hostOnlyComponent } from "../plugins/provenance";
import { ToolRequestCard } from "./ToolRequestCard";

export const inject = ["conversation", "agents"];
export const apply: PluginModule["apply"] = (ctx) => {
  // Not part of what plugins are given, and refused to any caller but this
  // built-in feature, so no plugin can answer an agent's request as its owner.
  const review = (ctx.agents as AgentsService).toolRequestReview();
  ctx.conversation.registerMessage({
    id: "tool-request",
    title: "Tool request",
    matches: (message) => !!message.toolRequest,
    // Called, not rendered, so the renderer's own props hold only `message`;
    // plugins can't read this renderer's component.
    component: hostOnlyComponent(({ message }) =>
      ToolRequestCard({ message, review }),
    ),
  });
};
