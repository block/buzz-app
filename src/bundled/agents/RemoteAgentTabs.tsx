import { useEffect, useState, useSyncExternalStore } from "react";
import { ModelPicker } from "../../features/agents/ModelPicker";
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

type Side = keyof ConfigBase;
/** The Select value that opens typed entry; never saved. */
const CUSTOM = "\u0000custom";
type Fields = Record<string, string>;

/** A form over the agent's synced config, kept per side: an untouched side
 * shows its config as it arrives; a side's first edit pins the head it was
 * made over, and Save revises only edited sides against those heads, so a
 * stale edit conflicts instead of overwriting. A side the relay confirms
 * leaves the draft, so a retry never resubmits it over its own write. */
function useDraft(
  agents: Pick<Agents, "save">,
  agent: Agent,
  synced: Record<Side, Fields>,
) {
  const [drafts, setDrafts] = useState<
    Partial<Record<Side, { value: Fields; base: string | null | undefined }>>
  >({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dirty = Object.keys(drafts).length > 0;
  // The shared tabs ask before switching away from an unsaved edit.
  useAgentSaveState(dirty, saving);
  const value = (side: Side) => drafts[side]?.value ?? synced[side];
  const edit = (side: Side, value: Fields) =>
    setDrafts((prior) => ({
      ...prior,
      [side]: {
        value,
        base: prior[side] ? prior[side].base : agent.configBase?.[side],
      },
    }));
  const save = async (config: (side: Side) => object) => {
    const edited = Object.keys(drafts) as Side[];
    setSaving(true);
    setError("");
    try {
      await agents.save(
        agent.key,
        {
          config: Object.assign(
            { ...(agent.config as object) },
            ...edited.map(config),
          ),
          base: Object.fromEntries(
            edited.map((side) => [side, drafts[side]?.base]),
          ),
        },
        (side) => setDrafts(({ [side]: _confirmed, ...rest }) => rest),
      );
      setDrafts({});
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };
  // Nothing to revise on a side until its config has arrived here.
  const missing = (side: Side) =>
    !agent.configProblem && agent.configBase?.[side] === undefined;
  return {
    value,
    dirty,
    // Locked while saving too: a confirmation clears the draft, so an edit
    // typed meanwhile would be lost.
    locked: (side: Side) => saving || !!agent.configProblem || missing(side),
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
  const form = useDraft(agents, agent, {
    settings: Object.fromEntries(
      names.map((name) => [name, fieldOf(agent, name)]),
    ),
    instructions: { instructions: fieldOf(agent, "instructions") },
  });
  const listed = useAgentModels(agents, agent);
  const values = form.value("settings");
  const locked = form.locked("settings");
  const set = (change: Fields) =>
    form.edit("settings", { ...values, ...change });
  const offered = suggestions(listed, values);
  // A new model may not support the old thinking level.
  const clearEffort = "effort" in schema ? { effort: "" } : {};
  // A provider changes its models, so its model and effort start over.
  const change = (name: string, value: string) =>
    set(
      name === "provider"
        ? { provider: value, model: "", ...clearEffort }
        : { [name]: value },
    );
  // String fields the owner chose to type, though the list offers choices.
  const [typing, setTyping] = useState<ReadonlySet<string>>(new Set());
  const row = (name: string, rule: string | readonly string[]) => {
    const label = FIELD_LABELS[name] ?? name;
    const value = values[name] ?? "";
    if (name === "model")
      return (
        <ModelPicker
          key={name}
          label={label}
          allowCustomModel
          models={offered.model}
          value={value}
          defaultLabel="Server default"
          defaultDescription="Set on the server"
          disabled={locked}
          onChange={(model) => set({ model, ...clearEffort })}
        />
      );
    const choices =
      rule === "string"
        ? offered[name as "provider" | "effort"]?.map(({ id, label }) => [
            id,
            label,
          ])
        : (rule as readonly string[]).map((choice) => [
            choice,
            CHOICE_LABELS[choice] ?? choice,
          ]);
    if (choices?.length && !typing.has(name)) {
      const options = [["", "Server default"], ...choices];
      // A saved value the list lacks still shows, and is kept.
      if (value && !options.some(([id]) => id === value))
        options.push([value, value]);
      // The list is a suggestion: a string field still takes any value.
      if (rule === "string") options.push([CUSTOM, "Custom…"]);
      return (
        <Select
          key={name}
          label={label}
          variant="preference"
          value={value}
          groups={[
            {
              label,
              options: options.map(([value = "", label = ""]) => ({
                value,
                label,
              })),
            },
          ]}
          disabled={locked}
          onValueChange={(value: string) =>
            value === CUSTOM
              ? setTyping((prior) => new Set([...prior, name]))
              : change(name, value)
          }
        />
      );
    }
    return (
      <PreferenceRow
        key={name}
        title={label}
        trailing={
          <Input
            aria-label={label}
            placeholder="Server default"
            value={value}
            disabled={locked}
            // Typing a custom value, then back to the list once done: the
            // list shows a typed value it lacks, and an empty one as default.
            autoFocus={typing.has(name)}
            onBlur={() =>
              setTyping((prior) => {
                const next = new Set(prior);
                next.delete(name);
                return next;
              })
            }
            onChange={(event) => change(name, event.target.value)}
          />
        }
      />
    );
  };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save((side) =>
          side === "settings"
            ? // An empty field leaves the setting to the server's default.
              Object.fromEntries(
                names.map((name) => [name, values[name] || undefined]),
              )
            : form.value("instructions"),
        );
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
        {Object.entries(schema).map(([name, rule]) => row(name, rule))}
      </SettingsGroup>
      {names.length > 0 && (
        <p className="m-0 text-body-sm text-secondary">
          {listed
            ? "These are the models its server last reported. If one doesn't work, the agent says so in its reply to the next mention."
            : "Leave a field empty to use the server's default."}
        </p>
      )}
      <AgentInstructions
        value={form.value("instructions").instructions ?? ""}
        disabled={form.locked("instructions")}
        onChange={(instructions) => form.edit("instructions", { instructions })}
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

/** The agent's server-reported model list, read again whenever its settings
 * head changes, so a panel opened before its config arrived fills in. */
function useAgentModels(agents: Pick<Agents, "agentModels">, agent: Agent) {
  const [models, setModels] = useState<AgentModels>();
  const head = agent.configBase?.settings;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new settings head means its channel may now hold a list
  useEffect(() => {
    const abort = new AbortController();
    agents
      .agentModels?.(agent.key, abort.signal)
      .then((found) => !abort.signal.aborted && setModels(found))
      .catch(() => {
        // No list: the fields stay typed.
      });
    return () => abort.abort();
  }, [agents, agent.key, head]);
  return models;
}

/** Choices from the list: its providers, the chosen provider's models, and
 * the chosen model's efforts. */
export function suggestions(
  listed: AgentModels | undefined,
  values: Record<string, string | undefined>,
): Record<"provider" | "model" | "effort", { id: string; label: string }[]> {
  const all = listed?.models ?? [];
  const rows = all.filter(
    // With no provider chosen, only rows that name none: the server's
    // default provider may not serve another's models.
    (row) => row.provider === (values.provider || undefined),
  );
  const model = rows.find((row) => row.id === values.model);
  return {
    provider: [...new Set(all.flatMap((row) => row.provider ?? []))].map(
      (id) => ({ id, label: id }),
    ),
    model: rows.map(({ id, label }) => ({ id, label })),
    effort: (model?.efforts ?? []).map((id) => ({ id, label: id })),
  };
}
