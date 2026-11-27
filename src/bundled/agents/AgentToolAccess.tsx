import { useEffect, useId, useMemo, useState } from "react";
import type { Agent, Agents } from "../../features/agents/service";
import {
  PRESET_INFO,
  toolPreset,
  type ToolPreset,
} from "../../features/agents/tool-access";
import { AgentSaveButton } from "../../features/agents/AgentSaveButton";
import { InlineHeader } from "../../shared/design-system/ui/Header";
import { Field } from "../../shared/design-system/ui/Field";
import { Radio, RadioGroup } from "../../shared/design-system/ui/RadioGroup";

/** The shared Tools tab for bundled local harnesses. The role is config on
 * this device, so older app versions' strict synced-settings schema stays valid. */
export function AgentToolAccess({
  agents,
  agent,
}: {
  agents: Agents;
  agent: Agent;
}) {
  const saved = useMemo(() => toolPreset(agent.config), [agent.config]);
  const [draft, setDraft] = useState<ToolPreset>(saved);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const form = useId();
  const dirty = saved !== draft;
  useEffect(() => {
    if (!dirty) setDraft(saved);
  }, [saved, dirty]);
  const save = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    setError("");
    try {
      const config =
        agent.config &&
        typeof agent.config === "object" &&
        !Array.isArray(agent.config)
          ? (agent.config as Record<string, unknown>)
          : {};
      await agents.save(agent.key, {
        config: { ...config, toolPreset: draft },
        ...(agent.configBase && { base: agent.configBase }),
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      id={form}
      className="grid min-w-0 gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <InlineHeader
        title="Tool access"
        subtitle="Choose which Buzz and plugin tools this agent is offered on this device. Fewer tools keep its context focused. Changes apply from its next turn."
      />
      <Field
        label="Tool access role"
        labelVisibility="hidden"
        nativeLabel={false}
      >
        <RadioGroup
          aria-label="Tool access role"
          value={draft}
          onValueChange={(preset) => {
            setDraft(preset as ToolPreset);
            setError("");
          }}
          disabled={saving}
        >
          {PRESET_INFO.map((preset) => (
            <Radio
              key={preset.id}
              value={preset.id}
              variant="card"
              label={preset.label}
              description={preset.description}
            />
          ))}
        </RadioGroup>
      </Field>
      <p className="m-0 text-body-sm text-subtle">
        This changes which Buzz and plugin tools the agent is offered. It
        doesn't hide the harness's own tools or apps the harness connects to,
        and it doesn't change the owner's harness permissions.
      </p>
      {error && (
        <p role="alert" className="m-0 text-body-sm text-danger">
          {error}
        </p>
      )}
      <AgentSaveButton
        form={form}
        saving={saving}
        dirty={dirty}
        disabled={!dirty || saving}
      />
    </form>
  );
}
