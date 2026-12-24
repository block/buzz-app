// What every agent type's Settings tab shares: unsaved edits that survive
// changes made elsewhere, the choice when both sides changed one setting, and
// saving. Types bring their own fields and checks.
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Accordion } from "../../shared/design-system/ui/Accordion";
import { Button } from "../../shared/design-system/ui/Button";
import type { SessionScope } from "../agent-harness/session-scope";
import { AgentSaveButton } from "./AgentSaveButton";
import { offRecommended, onRecommended } from "./recommended";
import type { AgentViewProps } from "./service";
import { type SettingKeys, useSettingsDraft } from "./settings-draft";

/** Fields changed as one, and how their conflict reads. Without `describe`,
 * the first field is long text, shown on request. */
export type Setting<C> = Readonly<{
  label: string;
  keys: readonly (keyof C)[];
  describe?(config: C): ReactNode;
}>;

type Common = Readonly<{
  instructions: string;
  workspace: string;
  scope: SessionScope;
  compactAt?: string;
}>;
/** The settings most types have. */
export const COMMON_SETTINGS = {
  instructions: { label: "Instructions", keys: ["instructions"] },
  workspace: {
    label: "Workspace",
    keys: ["workspace"],
    describe: ({ workspace }) => workspace,
  },
  scope: {
    label: "Session scope",
    keys: ["scope"],
    describe: ({ scope }) => `One session per ${scope}`,
  },
  compactAt: {
    label: "Auto-compact at",
    keys: ["compactAt"],
    describe: ({ compactAt }) =>
      compactAt ? `${Number(compactAt) / 1000}K tokens` : "Harness default",
  },
} as const satisfies Record<string, Setting<Common>>;

/** A Settings tab's draft of `agent`'s config as `read` parses it, and its
 * save. The type's tab sets `reconcilesConfig`, so the draft also outlives a
 * config that can't be read for a while. */
export function useSettingsForm<C extends object, G extends string>(
  { agent, save, settingsHost }: AgentViewProps<C>,
  read: (config: unknown) => C,
  settings: Readonly<Record<G, Setting<NoInfer<C>>>>,
  /** Whether the type holds an edit of its own beside the draft, given the
   * last config that could be read. */
  alsoChanged: (latest: NoInfer<C>) => boolean = () => false,
) {
  const id = useId();
  const config = read(agent.config);
  // A Custom agent's save drops a mark left from before, which a later blank
  // synced model would otherwise turn back on.
  const saved = onRecommended(config) ? config : offRecommended(config);
  const unavailable = !!agent.configProblem && !settingsHost?.pendingSave;
  const edits = useSettingsDraft(
    `${agent.key}:${agent.type}`,
    saved,
    Object.fromEntries(
      Object.entries<Setting<C>>(settings).map(([group, { keys }]) => [
        group,
        keys,
      ]),
    ) as SettingKeys<C, G>,
    !unavailable,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const configChanged = edits.changed || alsoChanged(edits.latest);
  const changed = configChanged || Boolean(settingsHost?.pendingSave);
  // The draft incorporates the current props; revise that exact snapshot.
  // The host routes staged provider changes through pendingSave instead.
  const write = async (next: C) => {
    // A dialog opened before the config became unreadable can still save, and
    // would replace what can't be read with blanks.
    if (unavailable)
      throw new Error(
        "This agent's configuration can't be read. Try again when it's available.",
      );
    await save(next, { base: agent.configBase ?? {} });
  };
  /** Holds the form while `work` saves, and shows why it failed. Resolves to
   * whether it saved. */
  const run = async (work: () => Promise<void>) => {
    setSaving(true);
    setError("");
    try {
      await work();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setSaving(false);
    }
  };
  return {
    ...edits,
    id,
    settings,
    saved,
    /** Edited here, apart from a type change the host has staged. */
    configChanged,
    changed,
    unavailable,
    saving,
    error,
    run,
    write,
    /** Saves what `prepare` makes of the draft, unless it throws. */
    submit: async (prepare: () => C | Promise<C>) => {
      if (saving || edits.conflicts.length || !changed || unavailable)
        return false;
      return run(async () => {
        const next = await prepare();
        edits.submitted(next);
        await write(next);
      });
    },
  };
}
type Form<C extends object, G extends string> = ReturnType<
  typeof useSettingsForm<C, G>
>;

/** The form around a type's fields, with its problems above them and Save. */
export function SettingsForm<C extends object, G extends string>({
  form,
  onSubmit,
  disabled = false,
  children,
}: {
  form: Form<C, G>;
  onSubmit(): void;
  /** Holds Save for the type's own reasons. */
  disabled?: boolean;
  children: ReactNode;
}) {
  const { id, error, unavailable, saving, changed, conflicts } = form;
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);
  return (
    <form
      id={id}
      className="grid gap-4 [container-type:inline-size]"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {unavailable && (
        <p className="m-0 text-body-sm text-muted">
          Your edits stay in this form. You can save them, including Workspace
          changes, when configuration is available again.
        </p>
      )}
      {error && (
        <p ref={alert} tabIndex={-1} role="alert" className="buzz-field-error">
          {error}
        </p>
      )}
      {children}
      <AgentSaveButton
        form={id}
        saving={saving}
        dirty={changed}
        disabled={!changed || conflicts.length > 0 || unavailable || disabled}
      />
    </form>
  );
}

/** Beside a setting's field: the choice between its two values, once it was
 * changed both here and elsewhere. */
export function SettingConflict<C extends object, G extends string>({
  form,
  group,
  describe = form.settings[group].describe,
  onUseLatest,
}: {
  form: Form<C, G>;
  group: G;
  /** Replaces the setting's own, for words only the tab knows. */
  describe?: ((config: C) => ReactNode) | undefined;
  /** Drops what the type holds beside the draft for this setting. */
  onUseLatest?(): void;
}) {
  if (!form.conflicts.includes(group)) return null;
  const { label, keys } = form.settings[group];
  const { draft, latest, saving, unavailable, resolve } = form;
  const [text] = keys;
  return (
    <fieldset
      aria-label={`${label} conflict`}
      className="m-0 grid min-w-0 gap-2 border-0 px-0 py-3"
    >
      <p role="alert" className="m-0 text-body-sm text-warning">
        {label} changed elsewhere. Choose which changes to keep.
      </p>
      {describe ? (
        <div className="text-body-sm break-words">
          <p className="m-0">Latest: {describe(latest)}</p>
          <p className="m-0">Yours: {describe(draft)}</p>
        </div>
      ) : (
        <Accordion
          items={[
            {
              value: "latest",
              title: `View latest ${label.toLowerCase()}`,
              content: (
                <p className="m-0 whitespace-pre-wrap break-words text-body-sm">
                  {(text && String(latest[text])) ||
                    `No ${label.toLowerCase()}`}
                </p>
              ),
            },
          ]}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={saving || unavailable}
          onClick={() => {
            resolve(group, true);
            onUseLatest?.();
          }}
        >
          Use latest
        </Button>
        <Button
          disabled={saving || unavailable}
          onClick={() => resolve(group, false)}
        >
          Keep mine
        </Button>
      </div>
    </fieldset>
  );
}
