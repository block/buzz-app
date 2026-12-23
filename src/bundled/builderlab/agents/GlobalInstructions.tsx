import { useEffect, useRef, useState } from "react";
import { RobotIcon } from "../../../shared/design-system/icons";
import { Button } from "../../../shared/design-system/ui/Button";
import { EmptyState } from "../../../shared/design-system/ui/EmptyState";
import { Field } from "../../../shared/design-system/ui/Field";
import { Textarea } from "../../../shared/design-system/ui/Textarea";
import type { Proposals } from "../proposals";
import {
  MAX_INSTRUCTIONS_LENGTH,
  validInstructions,
  type AgentClient,
} from "./client";

const COUNTER_FROM = MAX_INSTRUCTIONS_LENGTH - 2_000;
const MAX_FILE_BYTES = 1_000_000;

function problem(value: string) {
  if (value.length > MAX_INSTRUCTIONS_LENGTH)
    return `Use at most ${MAX_INSTRUCTIONS_LENGTH.toLocaleString("en-US")} characters.`;
  if (!validInstructions(value))
    return "Add some text, or clear the field to remove the instructions.";
  return undefined;
}

/** Account-wide instructions shared by every remote agent. */
export function GlobalInstructions({
  client,
  subject,
  proposals,
  proposal: token,
}: {
  client: AgentClient;
  /** The signed-in account, which a proposal must have been made for. */
  subject?: string | undefined;
  proposals?: Proposals | undefined;
  /** A plugin's proposal to review here, by its opaque token. */
  proposal?: string | undefined;
}) {
  const [proposed] = useState(() => {
    const found = token ? proposals?.get(token) : undefined;
    return found && found.subject === subject ? found : undefined;
  });
  const [otherAccount] = useState(() => {
    const found = token ? proposals?.get(token) : undefined;
    return !!found && found.subject !== subject;
  });
  const [reviewing, setReviewing] = useState(!!proposed);
  const seeded = useRef(false);
  const [saved, setSaved] = useState<string>();
  const [draft, setDraft] = useState("");
  const [loadError, setLoadError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [importError, setImportError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const file = useRef<HTMLInputElement>(null);
  const edited = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` reruns the load for Try again.
  useEffect(() => {
    const load = new AbortController();
    setLoadError(undefined);
    client.getRemoteAgentSettings(load.signal).then(
      ({ globalInstructions }) => {
        if (load.signal.aborted) return;
        setSaved(globalInstructions);
        if (proposed && !seeded.current) {
          // The user's own unsaved text stays in the editor; the proposal
          // replaces it only when they choose Use proposal.
          seeded.current = true;
          edited.current = true;
          setDraft(proposed.displaced ?? proposed.draft);
        } else if (!edited.current) setDraft(globalInstructions);
      },
      (reason) => {
        if (!load.signal.aborted)
          setLoadError(
            reason instanceof Error
              ? reason.message
              : "Could not load global instructions.",
          );
      },
    );
    return () => load.abort();
  }, [client, attempt, proposed]);
  useEffect(() => {
    if (!proposals || subject === undefined) return;
    proposals.setUnsaved(
      subject,
      saved !== undefined && draft !== saved ? draft : undefined,
    );
    return () => proposals.setUnsaved(subject, undefined);
  }, [proposals, subject, saved, draft]);
  useEffect(() => {
    if (otherAccount && token) proposals?.resolve(token);
  }, [otherAccount, token, proposals]);
  const controller = useRef<AbortController>(undefined);
  useEffect(() => () => controller.current?.abort(), []);

  if (loadError)
    return (
      <div role="alert">
        <EmptyState
          icon={<RobotIcon />}
          title="Couldn’t load instructions"
          description={loadError}
          action={
            <Button variant="subtle" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
          }
        />
      </div>
    );
  if (saved === undefined)
    return (
      <p role="status" className="text-body-sm text-secondary">
        Loading instructions…
      </p>
    );

  const dirty = draft !== saved;
  const finish = () => {
    if (proposed) proposals?.resolve(proposed.token);
    setReviewing(false);
  };
  const replaced =
    proposed &&
    proposed.displaced !== undefined &&
    proposed.displaced !== proposed.draft;
  const invalid = dirty ? problem(draft) : undefined;
  const edit = (value: string) => {
    edited.current = true;
    setDraft(value);
    setSaveError(undefined);
  };
  const save = async () => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setSaving(true);
    setSaveError(undefined);
    try {
      const result = await client.saveRemoteAgentSettings(
        draft,
        request.signal,
      );
      if (request.signal.aborted) return;
      edited.current = false;
      setSaved(result.globalInstructions);
      setDraft(result.globalInstructions);
      finish();
    } catch (reason) {
      if (!request.signal.aborted)
        setSaveError(
          reason instanceof Error
            ? reason.message
            : "Could not save global instructions.",
        );
    } finally {
      if (!request.signal.aborted) setSaving(false);
    }
  };
  const importFile = async (selected: File | undefined) => {
    if (!selected) return;
    setImportError(undefined);
    if (selected.size > MAX_FILE_BYTES) {
      setImportError("That file is too large to import.");
      return;
    }
    try {
      edit(await selected.text());
    } catch {
      setImportError("Couldn’t read that file.");
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {otherAccount && (
        <p role="status" className="m-0 text-body-sm text-secondary">
          That proposal was made for a different Builderlab account, so it was
          not applied.
        </p>
      )}
      {reviewing && proposed && (
        <div role="status" className="flex flex-col gap-2">
          <p className="m-0 text-body-sm text-secondary">
            {replaced && draft !== proposed.draft
              ? `Proposed by ${proposed.by}. Your unsaved changes are still in the editor.`
              : proposed.draft === saved
                ? `Proposed by ${proposed.by}. It matches the saved instructions.`
                : `Proposed by ${proposed.by}. Review the changes below, then Save or Discard.`}{" "}
            {saved.length.toLocaleString("en-US")} →{" "}
            {proposed.draft.length.toLocaleString("en-US")} characters.
          </p>
          {replaced && draft !== proposed.draft && (
            <div className="flex items-center gap-2">
              <Button variant="subtle" onClick={() => edit(proposed.draft)}>
                Use proposal
              </Button>
              <Button variant="subtle" onClick={finish}>
                Dismiss
              </Button>
            </div>
          )}
          {proposed.draft === saved && (
            <div>
              <Button variant="subtle" onClick={finish}>
                Dismiss
              </Button>
            </div>
          )}
        </div>
      )}
      <Field
        label="Global instructions"
        description="Added to every remote agent’s instructions. Changes apply on each agent’s next turn."
        error={invalid ?? saveError ?? importError}
        invalid={Boolean(invalid)}
      >
        <Textarea
          rows={10}
          value={draft}
          disabled={saving}
          onChange={(event) => edit(event.target.value)}
        />
      </Field>
      {draft.length >= COUNTER_FROM && (
        <p className="text-caption text-secondary" aria-live="polite">
          {draft.length.toLocaleString("en-US")} /{" "}
          {MAX_INSTRUCTIONS_LENGTH.toLocaleString("en-US")}
        </p>
      )}
      <div className="flex items-center gap-2">
        <input
          ref={file}
          type="file"
          hidden
          accept=".md,.txt,text/markdown,text/plain"
          aria-label="Instructions file"
          onChange={(event) => {
            void importFile(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <Button
          variant="subtle"
          disabled={saving}
          onClick={() => file.current?.click()}
        >
          Import from file
        </Button>
        {dirty && (
          <>
            <Button
              variant="prominent"
              loading={saving}
              disabled={Boolean(invalid)}
              onClick={() => void save()}
            >
              Save
            </Button>
            <Button
              variant="subtle"
              disabled={saving}
              onClick={() => {
                edited.current = false;
                finish();
                setDraft(saved);
                setSaveError(undefined);
                setImportError(undefined);
              }}
            >
              Discard
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
