// An agent that has only the tools its owner granted. Buzz enforces the grant
// when it starts `claude`, never by asking the model: the built-in tools it
// wasn't granted don't exist in the process (`--tools`), nothing else is
// allowed without asking and nobody is asked (`--permission-mode dontAsk`),
// and no settings file, CLAUDE.md, command, hook or MCP server of the
// computer's own loads to widen it. Buzz's own tools are refused in Buzz.
import { startList } from "../../features/agents/mcp-servers";

/** The built-in tools an owner can grant, by what they are for. */
export const GRANTS = ["read", "write", "web", "shell"] as const;
export type Grant = (typeof GRANTS)[number];

/** The built-in tools each grant adds. Editing a file needs reading it. */
const TOOLS: Readonly<Record<Grant, readonly string[]>> = {
  read: ["Read", "Grep", "Glob"],
  write: ["Read", "Edit", "Write"],
  web: ["WebFetch", "WebSearch"],
  shell: ["Bash"],
};
/** The permission rules each grant needs under `dontAsk`. The file tools
 * read inside the working folder without one, and a rule naming them would
 * let them read anywhere; edits are allowed in that folder only. */
const RULES: Readonly<Record<Grant, readonly string[]>> = {
  read: [],
  write: ["Edit(./**)"],
  web: ["WebFetch", "WebSearch"],
  shell: ["Bash"],
};

/** What an edit grant still refuses in its folder: the files another Claude
 * Code session working there would load as instructions, settings, hooks or
 * MCP servers, and the repository's own hooks. Other programs that act on
 * files in the folder are not covered: a granted agent that edits files
 * needs a folder of its own. */
const UNEDITABLE = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
  ".mcp.json",
  ".claude/**",
  ".git/**",
].flatMap((path) => [`Edit(./${path})`, `Edit(./**/${path})`]);

/** The built-ins `config.tools` grants, or undefined for an agent with every
 * tool. Saved as the grants' names, space-separated: an agent with the
 * setting on and nothing granted has an empty string. Anything unreadable
 * grants nothing. */
export function grantOf(
  config: Readonly<{ tools?: unknown }> | undefined,
): readonly Grant[] | undefined {
  const saved = config?.tools;
  if (saved === undefined) return undefined;
  const words = typeof saved === "string" ? saved.split(/\s+/) : [];
  return GRANTS.filter((grant) => words.includes(grant));
}

/** Whether this build lets an owner turn the setting on. A build without the
 * reader above starts an agent saved with a grant with every tool, so no
 * release build saves a new one until Stable holds a saved grant (Beta →
 * Stable in AGENTS.md). A grant already saved is held here like any other, and
 * its owner can turn it off. */
export const grantOffered = () =>
  import.meta.env.DEV && import.meta.env.VITE_BUZZ_GRANTED_TOOLS === "1";

/** `config` granted `grants`, or with every tool when undefined. */
export const withGrant = <C extends { tools?: string }>(
  config: C,
  grants: readonly Grant[] | undefined,
): C => {
  const { tools: _, ...rest } = config;
  return (
    grants
      ? { ...rest, tools: GRANTS.filter((g) => grants.includes(g)).join(" ") }
      : rest
  ) as C;
};

/** Whether `next` holds its agent to less than `prior` let it use: it has
 * a grant without some built-in tool or MCP server the agent had. */
export function narrowed(
  prior: Readonly<{ tools?: unknown }>,
  next: Readonly<{ tools?: unknown }>,
) {
  const grant = grantOf(next);
  if (!grant) return false;
  const had = grantOf(prior);
  const was = startList(prior);
  const now = startList(next);
  return (
    !had ||
    had.some((name) => !grant.includes(name)) ||
    // A server changed in Settings gets a new slot.
    was.servers.some(({ slot }) => !now.servers.some((s) => s.slot === slot)) ||
    was.enabledInherited.some((name) => !now.enabledInherited.includes(name))
  );
}

/** Why Buzz stopped a turn whose agent had a tool taken away. */
export const NARROWED =
  "This agent's tools were reduced while it was working, so Buzz stopped it.";

/** Why a granted agent doesn't start on an execution target: the target's
 * provider sets Claude's environment, settings and files there, so Buzz
 * can't tell what would load beside the grant. */
export const NO_TARGET =
  "Buzz can't hold an agent to granted tools on an execution target, so it doesn't start there with Only granted tools on.";

/** How Claude names an MCP server in a tool's name. */
const serverName = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_");

/** What a granted session may use, as Claude reports and takes it. */
export type GrantedTools = Readonly<{
  /** Its built-in tools. */
  builtins: readonly string[];
  /** Its permission rules: the built-ins that need one, each granted Buzz
   * tool, and each of its MCP servers whole. */
  allowed: readonly string[];
  /** Rules that refuse what an allowed tool would otherwise do. */
  denied: readonly string[];
  /** Whether the session may list `tool`, as `init` names it. */
  has(tool: string): boolean;
}>;

/** `own` are the granted Buzz tools as Claude names them, and `servers` the
 * MCP servers the session starts besides Buzz's. */
export function grantedTools(
  grants: readonly Grant[],
  own: readonly string[],
  servers: readonly string[],
): GrantedTools {
  const builtins = [...new Set(grants.flatMap((grant) => TOOLS[grant]))];
  const prefixes = servers.map((name) => `mcp__${serverName(name)}`);
  return {
    builtins,
    allowed: [...grants.flatMap((grant) => RULES[grant]), ...own, ...prefixes],
    denied: grants.includes("write") ? UNEDITABLE : [],
    has: (tool) =>
      builtins.includes(tool) ||
      own.includes(tool) ||
      prefixes.some((prefix) => tool.startsWith(`${prefix}__`)),
  };
}

/** The launch arguments that hold a session to `tools`. */
export const grantArgs = (tools: GrantedTools) => [
  // No user, project or local settings: they can allow tools and set hooks.
  "--setting-sources",
  "",
  "--disable-slash-commands",
  "--tools",
  tools.builtins.join(","),
  ...(tools.allowed.length ? ["--allowedTools", tools.allowed.join(",")] : []),
  ...(tools.denied.length ? ["--disallowedTools", tools.denied.join(",")] : []),
  "--permission-mode",
  "dontAsk",
];

/** What keeps the computer's own instructions and files out of its prompt. */
export const GRANT_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
  CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  CLAUDE_CODE_DISABLE_CRON: "1",
};

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown) =>
  typeof value === "string" ? value : undefined;

/** A plugin hook's answer about a tool, for a granted session: its refusal,
 * rebuilt from the fields that refuse or stop, or nothing. So no shape of
 * answer allows a tool or changes what it was called with. */
export function refusalOnly(event: string, output: Record<string, unknown>) {
  if (event !== "PreToolUse" && event !== "PermissionRequest") return output;
  const specific = record(output.hookSpecificOutput)
    ? output.hookSpecificOutput
    : {};
  const refusal: Record<string, unknown> = {};
  if (output.continue === false) {
    refusal.continue = false;
    const reason = text(output.stopReason);
    if (reason !== undefined) refusal.stopReason = reason;
  }
  if (output.decision === "block") {
    refusal.decision = "block";
    const reason = text(output.reason);
    if (reason !== undefined) refusal.reason = reason;
  }
  // Asking or deferring holds the call too, and here nobody can be asked.
  if (["deny", "ask", "defer"].includes(String(specific.permissionDecision))) {
    const reason = text(specific.permissionDecisionReason);
    refusal.hookSpecificOutput = {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      ...(reason !== undefined && { permissionDecisionReason: reason }),
    };
  } else if (
    record(specific.decision) &&
    specific.decision.behavior === "deny"
  ) {
    const message = text(specific.decision.message);
    refusal.hookSpecificOutput = {
      hookEventName: "PermissionRequest",
      decision: {
        behavior: "deny",
        ...(message !== undefined && { message }),
        ...(specific.decision.interrupt === true && { interrupt: true }),
      },
    };
  }
  return refusal;
}
