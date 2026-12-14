import { type RefObject, useRef, useState } from "react";
import type { Agent, Agents } from "../../features/agents/service";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Input } from "../../shared/design-system/ui/Input";

export function AgentPronounsDialog({
  agent,
  agents,
  finalFocus,
  onClose,
}: {
  agent: Agent;
  agents: Agents;
  finalFocus: RefObject<HTMLButtonElement | null>;
  onClose(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [pronouns, setPronouns] = useState(agent.pronouns ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await agents.save(agent.key, { pronouns });
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      title="Change pronouns"
      description="Visible in the communities this agent belongs to. Leave blank to clear."
      initialFocus={input}
      finalFocus={finalFocus}
      preventClose={saving}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      actions={
        <>
          <Button disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={saving}
            onClick={() => void save()}
          >
            Save
          </Button>
        </>
      }
    >
      <Input
        ref={input}
        aria-label="Pronouns"
        value={pronouns}
        placeholder="e.g. they/them"
        maxLength={40}
        disabled={saving}
        onChange={(event) => setPronouns(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing)
            void save();
        }}
      />
      {error && (
        <p role="alert" className="mt-2 text-body-sm text-danger">
          {error}
        </p>
      )}
    </Dialog>
  );
}
