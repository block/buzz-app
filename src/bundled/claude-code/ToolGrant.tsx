import {
  SettingsGroup,
  SettingsGroupExpand,
} from "../../shared/design-system/ui/SettingsGroup";
import { SwitchPreferenceRow } from "../../shared/design-system/ui/SwitchPreferenceRow";
import { type Grant, GRANTS, grantOf, NO_TARGET, withGrant } from "./grant";
import type { Config } from "./runtime";

const ROWS: Readonly<Record<Grant, readonly [string, string]>> = {
  read: ["Read files", "Only in the folder it works in."],
  write: [
    "Edit files",
    "Read, create and change files, only in the folder it works in. Give it a folder of its own: other agents that work there act on what it writes.",
  ],
  web: ["Use the web", "Fetch pages and search the web."],
  shell: [
    "Run commands",
    "Commands aren't held to a folder: they can reach whatever your account can.",
  ],
};

/** What a conflict shows for a saved grant. */
export const grantLabel = (config: Config) => {
  const grant = grantOf(config);
  if (!grant) return "Every tool";
  return grant.length
    ? `Only granted tools: ${grant.map((name) => ROWS[name][0].toLowerCase()).join(", ")}`
    : "Only granted tools";
};

/** The agent's tools: every tool, or only what its owner turns on here. */
export function ToolGrant({
  value,
  disabled,
  protectedAgent,
  remote,
  onChange,
}: {
  value: Config;
  disabled?: boolean;
  /** Its protection policy decides its tools. */
  protectedAgent?: boolean;
  /** It runs on an execution target, where a saved grant can only be
   * turned off. */
  remote?: boolean;
  onChange: (value: Config) => void;
}) {
  const grant = protectedAgent ? undefined : grantOf(value);
  return (
    <SettingsGroup>
      <SwitchPreferenceRow
        label="Only granted tools"
        description={
          protectedAgent
            ? "A protected agent's tools are set by its protection."
            : remote
              ? NO_TARGET
              : "On this computer, Claude Code starts with only Buzz's conversation tools, this agent's MCP servers and what you turn on here. It can't use anything else, and your own Claude Code settings, CLAUDE.md files, hooks, commands and MCP servers don't load."
        }
        checked={!!grant}
        disabled={disabled || !!protectedAgent || (remote && !grant)}
        onCheckedChange={(on) =>
          onChange(withGrant(value, on ? [] : undefined))
        }
      />
      <SettingsGroupExpand open={!!grant && !remote}>
        {GRANTS.map((name) => (
          <SwitchPreferenceRow
            key={name}
            label={ROWS[name][0]}
            description={ROWS[name][1]}
            checked={!!grant?.includes(name)}
            disabled={disabled}
            onCheckedChange={(on) =>
              onChange(
                withGrant(
                  value,
                  on
                    ? [...(grant ?? []), name]
                    : (grant ?? []).filter((other) => other !== name),
                ),
              )
            }
          />
        ))}
      </SettingsGroupExpand>
    </SettingsGroup>
  );
}
