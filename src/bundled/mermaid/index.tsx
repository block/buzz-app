import { msg } from "@lingui/core/macro";
import { i18n } from "../../features/localization/service";
import type { PluginModule } from "../../plugins/api";
import { MermaidDiagram } from "./MermaidDiagram";
import { MermaidExpand } from "./MermaidExpand";
import { mermaidValidator } from "./validate";

export const inject = ["conversation"];
export const apply: PluginModule["apply"] = (ctx) => {
  ctx.conversation.registerCodeBlock({
    id: mermaidValidator.id,
    title: i18n._(msg`Mermaid diagram`),
    matches: mermaidValidator.matches,
    component: MermaidDiagram,
    action: MermaidExpand,
  });
};
