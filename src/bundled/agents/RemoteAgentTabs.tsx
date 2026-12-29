import { useEffect, useId, useState, useSyncExternalStore } from "react";
import type { AgentModels } from "../../features/agents/agent-models";
import { useAgentSaveState } from "../../features/agents/AgentSaveButton";
import type { AgentSection } from "../../features/agents/tabs";
import type { ConfigBase } from "../../features/agents/community-config";
import type {
  Agent,
  Agents,
  RegisteredAgentType,
} from "../../features/agents/types";
import { Button } from "../../shared/design-system/ui/Button";
import { Input } from "../../shared/design-system/ui/Input";
import { Select } from "../../shared/design-system/ui/Select";
import { PreferenceRow } from "../../shared/design-system/ui/PreferenceRow";
import { SettingsGroup } from "../../shared/design-system/ui/SettingsGroup";
import { AgentInstructions } from "../../features/agents/AgentInstructions";

/** A self-hosted agent's sections for the shared agent tabs: its synced
 * config (NIP-AR), what its server reads. Controls for this device
 * (workspace, protection, activity) don't apply. */
export function selfHostedSections({
  agents,
  agent,
  type,
}: {
  agents: Pick<
    Agents,
    | "save"
    | "snapshot"
    | "subscribe"
    | "configHistory"
    | "addedTabs"
    | "agentModels"
  >;
  agent: Agent;
  type: RegisteredAgentType | undefined;
}): AgentSection[] {
  const schema = type?.syncedSettings?.schema;
  const problem = agent.configProblem && (
    <p role="alert" className="m-0 text-body-sm text-danger">
      {agent.configProblem}
    </p>
  );
  const sections: AgentSection[] = [
    {
      value: "agent:identity",
      label: "Identity",
      render: () => (
        <>
          {problem}
          <Identity
            agents={agents}
            agent={agent}
            type={type}
            schema={schema ?? {}}
          />
        </>
      ),
    },
    {
      value: "agent:teams",
      label: "Teams",
      render: () => <Teams agents={agents} agent={agent} />,
    },
  ];
  // Plugin tabs that take a self-hosted agent, such as Attention.
  for (const { key, title, when, component: Component } of agents.addedTabs()) {
    let shown = false;
    try {
      shown = when?.(agent) ?? false;
    } catch (error) {
      console.error(`Agent tab ${key} could not decide whether to show`, error);
    }
    if (shown)
      sections.push({
        value: `agent:added:${key}`,
        label: title,
        render: () => <Component agent={agent} />,
      });
  }
  return sections;
}

/** People's names for the synced fields and their choices. */
const FIELD_LABELS: Record<string, string> = {
  model: "Model",
  effort: "Thinking",
  provider: "Provider",
  voice: "Voice",
  scope: "Session scope",
};
const CHOICE_LABELS: Record<string, string> = {
  thread: "Each thread",
  channel: "Whole channel",
  community: "Whole community",
};

const fieldOf = (agent: Agent, name: string) => {
  const value = (agent.config as Record<string, unknown> | undefined)?.[name];
  return typeof value === "string" ? value : "";
};

/** A form over the agent's synced config: while clean it shows the config
 * as it arrives; the first edit pins the heads it was made over, and Save
 * revises those, so a stale edit conflicts instead of overwriting. */
function useDraft<T>(agents: Pick<Agents, "save">, agent: Agent, synced: T) {
  const [draft, setDraft] = useState<{
    value: T;
    base: ConfigBase | undefined;
  }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // The shared tabs ask before switching away from an unsaved edit.
  useAgentSaveState(!!draft, saving);
  const edit = (value: T) =>
    setDraft({ value, base: draft ? draft.base : agent.configBase });
  const save = async (config: object) => {
    const base = draft?.base;
    setSaving(true);
    setError("");
    try {
      await agents.save(agent.key, { config, ...(base && { base }) });
      setDraft(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };
  // Nothing to revise on a side until its config has arrived here.
  const missing = (side: keyof ConfigBase) =>
    !agent.configProblem && agent.configBase?.[side] === undefined;
  return {
    value: draft ? draft.value : synced,
    dirty: !!draft,
    // Locked while saving too: a confirmation clears the draft, so an edit
    // typed meanwhile would be lost.
    locked: (side: keyof ConfigBase) =>
      saving || !!agent.configProblem || missing(side),
    missing,
    edit,
    save,
    saving,
    error,
  };
}

function Waiting() {
  return (
    <p className="m-0 text-body-sm text-secondary">
      Waiting for its config to arrive from the relay…
    </p>
  );
}

/** One form over the agent's synced config, laid out as a local agent's
 * Identity tab: its harness, the synced settings, then instructions. While
 * clean it shows the config as it arrives; the first edit pins the heads it
 * was made over, and Save revises those, so a stale edit conflicts instead of
 * overwriting. */
function Identity({
  agents,
  agent,
  type,
  schema,
}: {
  agents: Pick<Agents, "save" | "agentModels">;
  agent: Agent;
  type: RegisteredAgentType | undefined;
  schema: NonNullable<RegisteredAgentType["syncedSettings"]>["schema"];
}) {
  const names = Object.keys(schema);
  const form = useDraft(
    agents,
    agent,
    Object.fromEntries(
      [...names, "instructions"].map((name) => [name, fieldOf(agent, name)]),
    ),
  );
  const listed = useAgentModels(agents, agent);
  const listId = useId();
  const values = form.value;
  const settingsLocked = form.locked("settings");
  const set = (name: string, value: string) =>
    form.edit({ ...values, [name]: value });
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        // An empty field leaves the setting to the server's default.
        const settings = Object.fromEntries(
          names.map((name) => [name, values[name] || undefined]),
        );
        void form.save({
          ...(agent.config as object),
          ...settings,
          instructions: values.instructions ?? "",
        });
      }}
    >
      <SettingsGroup>
        <PreferenceRow
          title="Harness"
          trailing={
            <span className="text-body-sm text-secondary">
              {type?.title ?? agent.type}
            </span>
          }
        />
        {Object.entries(schema).map(([name, rule]) => (
          <PreferenceRow
            key={name}
            title={FIELD_LABELS[name] ?? name}
            trailing={
              rule === "string" ? (
                <Input
                  aria-label={FIELD_LABELS[name] ?? name}
                  placeholder="Server default"
                  list={`${listId}-${name}`}
                  value={values[name] ?? ""}
                  disabled={settingsLocked}
                  onChange={(event) => set(name, event.target.value)}
                />
              ) : (
                <Select
                  label={FIELD_LABELS[name] ?? name}
                  variant="compact"
                  value={values[name] ?? ""}
                  groups={[
                    {
                      label: FIELD_LABELS[name] ?? name,
                      options: rule.map((value) => ({
                        value,
                        label: CHOICE_LABELS[value] ?? value,
                      })),
                    },
                  ]}
                  disabled={settingsLocked}
                  onValueChange={(value: string) => set(name, value)}
                />
              )
            }
          />
        ))}
      </SettingsGroup>
      {names.length > 0 && (
        <p className="m-0 text-body-sm text-secondary">
          {listed
            ? "Suggestions are the models its server last reported. If one doesn't work, the agent says so in its reply to the next mention."
            : "Leave a field empty to use the server's default."}
        </p>
      )}
      {Object.entries(suggestions(listed, values)).map(([name, options]) => (
        <datalist key={name} id={`${listId}-${name}`}>
          {options.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </datalist>
      ))}
      <AgentInstructions
        value={values.instructions ?? ""}
        disabled={form.locked("instructions")}
        onChange={(instructions) => set("instructions", instructions)}
      />
      {(form.missing("instructions") ||
        (names.length > 0 && form.missing("settings"))) && <Waiting />}
      <SaveRow
        saving={form.saving}
        error={form.error}
        disabled={form.saving || !!agent.configProblem || !form.dirty}
      />
    </form>
  );
}

function Teams({
  agents,
  agent,
}: {
  agents: Pick<Agents, "snapshot" | "subscribe">;
  agent: Agent;
}) {
  const snapshot = useSyncExternalStore(agents.subscribe, agents.snapshot);
  const teams = snapshot.teams.filter((team) =>
    team.members.includes(agent.pubkey),
  );
  return teams.length ? (
    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-body-sm">
      {teams.map((team) => (
        <li key={team.id}>{team.name}</li>
      ))}
    </ul>
  ) : (
    <p className="m-0 text-body-sm text-secondary">
      Not on a team yet. Add it to one from Your teams.
    </p>
  );
}

function SaveRow({
  saving,
  error,
  disabled,
}: {
  saving: boolean;
  error: string;
  disabled: boolean;
}) {
  return (
    <>
      {error && (
        <p role="alert" className="m-0 text-body-sm text-danger">
          {error}
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        loading={saving}
        disabled={disabled}
      >
        Save
      </Button>
    </>
  );
}

/** The agent's server-reported model list, read once per agent. */
function useAgentModels(agents: Pick<Agents, "agentModels">, agent: Agent) {
  const [models, setModels] = useState<AgentModels>();
  useEffect(() => {
    setModels(undefined);
    const abort = new AbortController();
    agents
      .agentModels?.(agent.key, abort.signal)
      .then((found) => !abort.signal.aborted && setModels(found))
      .catch(() => {
        // No list: the fields stay typed.
      });
    return () => abort.abort();
  }, [agents, agent.key]);
  return models;
}

/** Typed-entry suggestions from the list: providers, then the chosen
 * provider's models, then the chosen model's efforts. A typed value is never
 * replaced, so one the list lacks still shows. */
export function suggestions(
  listed: AgentModels | undefined,
  values: Record<string, string | undefined>,
): Record<string, [string, string][]> {
  if (!listed) return {};
  const rows = listed.models.filter(
    (row) => !values.provider || row.provider === values.provider,
  );
  const model = rows.find((row) => row.id === values.model);
  return {
    provider: [
      ...new Set(listed.models.flatMap((row) => row.provider ?? [])),
    ].map((provider) => [provider, provider]),
    model: rows.map((row) => [row.id, row.label]),
    effort: (model?.efforts ?? []).map((effort) => [effort, effort]),
  };
}
