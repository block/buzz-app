// Which Buzz and plugin tools an agent is offered, by its device-local role.
// A narrower role keeps tools it doesn't need out of the model's context; it
// does not limit the harness's own tools or the owner's harness permissions.
export const TOOL_PRESETS = ["coder", "builder", "reviewer"] as const;
export type ToolPreset = (typeof TOOL_PRESETS)[number];
export type ToolConfig = Readonly<{ toolPreset?: string }>;

type Described = Readonly<{
  id: ToolPreset;
  label: string;
  description: string;
}>;
/** In the order the Tools tab offers them; `coder` is the default. */
export const PRESET_INFO: readonly Described[] = [
  {
    id: "coder",
    label: "All",
    description:
      "Offered every Buzz and plugin tool, including administration of channels, members, agents, plugins and settings. The default.",
  },
  {
    id: "builder",
    label: "Builder",
    description:
      "Offered Buzz tools for reading, conversations, notes and canvases, and plugin tools that read or send messages.",
  },
  {
    id: "reviewer",
    label: "Reviewer",
    description:
      "Offered Buzz tools for reading and conversations, and plugin tools that read or send messages.",
  },
];

/** What a plugin tool does, which decides the roles offered it. A plugin
 * tool that declares none is offered only to All. */
export type ToolEffect = "read" | "message" | "coordinate" | "deliverable";

const BUZZ_TOOL_EFFECTS: Readonly<Record<ToolEffect, readonly string[]>> = {
  read: [
    "buzz_help",
    "agent_types",
    "agent_read",
    "team_read",
    "read",
    "search",
    "channel_list",
    "channel_get",
    "workspace_list",
    "member_list",
    "users",
    "mem_get",
    "notes_get",
    "canvas_get",
    "canvas_history",
    "media_get",
    "interest_show",
    "interest_list",
    "watch_show",
    "watch_list",
    "solo_worker_connections",
    "solo_worker_readiness",
    "solo_worker_read",
    "solo_worker_list",
    "plugin_list",
    "plugin_discover",
    "plugin_request_status",
    "settings_list",
    "settings_get",
    "bestie_get",
  ],
  message: [
    "send",
    "reply_in_subthread",
    "edit",
    "delete",
    "react",
    "pin",
    "dm",
  ],
  coordinate: [
    "agent_create",
    "agent_update",
    "team_update",
    "self_handoff",
    "channel_join",
    "channel_leave",
    "mem_set",
    "mem_rm",
    "tabs",
    "interest_set",
    "interest_remove",
    "watch_add",
    "watch_update",
    "watch_enable",
    "watch_disable",
    "watch_remove",
    "watch_rearm",
    "solo_worker_create",
    "solo_worker_send",
    "solo_worker_stop",
    "solo_worker_archive",
    "bestie_set",
    "bestie_clear",
  ],
  deliverable: [
    "channel_create",
    "channel_move",
    "channel_update",
    "channel_archive",
    "channel_unarchive",
    "channel_delete",
    "member_add",
    "member_remove",
    "notes_set",
    "notes_rm",
    "canvas_set",
    "canvas_restore",
    "repo",
    "plugin_disable",
    "plugin_request",
    "settings_set",
  ],
};
const BUZZ_EFFECT = new Map(
  Object.entries(BUZZ_TOOL_EFFECTS).flatMap(([effect, names]) =>
    names.map((name) => [name, effect as ToolEffect]),
  ),
);
/** Notes and canvases: shared work a builder contributes to, unlike
 * channel, member, plugin or settings administration. */
const CONTENT = new Set([
  "notes_set",
  "notes_rm",
  "canvas_set",
  "canvas_restore",
]);
/** Exported so a test can keep every built-in Buzz tool classified. */
export const classifiedBuzzTool = (name: string) => BUZZ_EFFECT.has(name);

export function toolPreset(config: unknown): ToolPreset {
  const value =
    config && typeof config === "object"
      ? (config as ToolConfig).toolPreset
      : undefined;
  return TOOL_PRESETS.includes(value as ToolPreset)
    ? (value as ToolPreset)
    : "coder";
}

export function pickToolConfig(raw: unknown): ToolConfig {
  const value =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return typeof value.toolPreset === "string"
    ? { toolPreset: value.toolPreset }
    : {};
}

/** Empty for All, so existing sessions keep their fingerprints. */
export function toolPolicyKey(config: unknown) {
  const preset = toolPreset(config);
  return preset === "coder" ? "" : preset;
}

export function buzzToolEffect(
  name: string,
  added: readonly Readonly<{ name: string; effect?: ToolEffect }>[] = [],
): ToolEffect {
  const plugin = added.find((tool) => tool.name === name);
  if (plugin) return plugin.effect ?? "deliverable";
  return BUZZ_EFFECT.get(name) ?? "deliverable";
}

/** Whether a role is offered a Buzz or plugin tool. */
export function buzzToolAllowed(
  name: string,
  config: unknown,
  added: readonly Readonly<{ name: string; effect?: ToolEffect }>[] = [],
) {
  const preset = toolPreset(config);
  if (preset === "coder") return true;
  const effect = buzzToolEffect(name, added);
  if (effect === "read" || effect === "message") return true;
  const plugin = added.some((tool) => tool.name === name);
  return preset === "builder" && !plugin && CONTENT.has(name);
}
