// An ACP agent's settings: a preset or a typed command, its args and env, and
// the screen where the owner confirms the exact launch before it can run.
import {
  type FocusEvent,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Transcript } from "../../features/agents/activity-transcript";
import { AgentInstructions } from "../../features/agents/AgentInstructions";
import { useOpenTranscript } from "../../features/agents/OpenedConversation";
import { TranscriptPanel } from "../../features/agents/TranscriptPanel";
import {
  OpenTranscriptTab,
  TranscriptTab,
  tabRow,
} from "../../features/agents/transcript-tab";
import {
  COMMON_SETTINGS,
  type Setting,
  SettingConflict,
  SettingsForm,
  useSettingsForm,
} from "../../features/agents/SettingsForm";
import type {
  AgentCreateProps,
  AgentViewProps,
} from "../../features/agents/service";
import type { AgentKey } from "../../features/agents/membership";
import { PanelSubview } from "../../features/panels/PanelSubview";
import { useClockFormat } from "../../shared/clock-preference";
import { formatItemTimestamp } from "../../shared/datetime";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { Input } from "../../shared/design-system/ui/Input";
import { Select } from "../../shared/design-system/ui/Select";
import { Textarea } from "../../shared/design-system/ui/Textarea";
import {
  approve,
  approved,
  type Config,
  problems,
  config as readConfig,
  isPath,
  shownValue,
  withPreset,
} from "./config";
import { READY, type SignInNeeded } from "./harness";
import { type ModelCache, picks } from "./models";
import { CUSTOM, preset, PRESETS } from "./presets";

/** Said above a transcript the harness could load only part of. */
const MISSING =
  "Some earlier sessions of this conversation can no longer be read, so this history is incomplete.";

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const PRESET_GROUPS = [
  {
    label: "",
    options: [
      ...PRESETS.map(({ id, title, verified }) => ({
        value: id,
        label: verified ? title : `${title} (unverified)`,
      })),
      { value: CUSTOM, label: "Custom command" },
    ],
  },
];

type Row = Readonly<{ name: string; value: string }>;
const rowsOf = (env: Config["env"]): Row[] =>
  Object.entries(env).map(([name, value]) => ({ name, value }));
const replaced = (rows: readonly Row[], at: number, row: Row) =>
  rows.map((old, index) => (index === at ? row : old));
/** What an env row is called to a screen reader: its place, and its name
 * once it has one. Draft rows can share a name. */
const rowLabel = ({ name }: Row, index: number) =>
  `variable ${index + 1}${name.trim() ? ` (${name.trim()})` : ""}`;
/** The launch fields whose problems wait until the owner leaves them. */
type Part = "command" | "args" | "env" | "workspace";
/** A launch with nothing wrong, to check one field at a time against. */
const SOUND = { command: "harness", args: [], env: {}, workspace: "~/" };
/** `value`'s problems in its `part` alone. */
const problemsIn = (value: Config, part: Part) =>
  problems({ ...value, ...SOUND, [part]: value[part] });
/** What the rows would lose on save: a value with no name, or a name set
 * twice. */
function rowProblems(rows: readonly Row[]): string[] {
  const names = rows.map(({ name }) => name.trim()).filter(Boolean);
  return [
    ...(rows.some(({ name, value }) => !name.trim() && value)
      ? ["Name every variable that has a value."]
      : []),
    ...[...new Set(names.filter((name, i) => names.indexOf(name) !== i))].map(
      // Named as `problems` names it, so the two messages merge.
      (name) => `\`${isPath(name) ? "PATH" : name}\` is set more than once.`,
    ),
  ];
}
/** What an approval covers, to compare. */
const launchOf = ({ command, args, env, workspace }: Config) =>
  JSON.stringify([command, args, env, workspace]);
const envOf = (rows: readonly Row[]) =>
  Object.fromEntries(
    rows.filter(({ name }) => name.trim()).map((r) => [r.name.trim(), r.value]),
  );

const SETTINGS = {
  instructions: COMMON_SETTINGS.instructions,
  workspace: COMMON_SETTINGS.workspace,
  scope: { ...COMMON_SETTINGS.scope, label: "Sessions" },
  command: {
    label: "Command",
    keys: ["preset", "command", "args"],
    first: ["preset"],
    describe: (config) =>
      `${preset(config.preset)?.title ?? "Custom command"} · ${[
        config.command || "None",
        ...config.args.map((arg) => JSON.stringify(arg)),
      ].join(" ")}`,
  },
  // Never the values, which the form hides too.
  env: {
    label: "Environment",
    keys: ["env"],
    describe: ({ env }) =>
      Object.entries(env)
        .map(([name, value]) => {
          const shown = shownValue(name, value);
          return shown === undefined ? name : `${name}=${shown}`;
        })
        .join(", ") || "No variables",
  },
  model: {
    label: "Model and effort",
    keys: ["model", "effort"],
    describe: ({ model, effort }) =>
      `${model || "Harness default"} · ${effort || "default"} effort`,
  },
} as const satisfies Record<string, Setting<Config>>;

/** Whether the stored config's approval covers its launch as saved. */
function useApproved(value: Config) {
  const [current, setCurrent] = useState(false);
  const key = JSON.stringify(value);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `value` follows `key`.
  useEffect(() => {
    let live = true;
    approved(value).then((ok) => live && setCurrent(ok));
    return () => {
      live = false;
    };
  }, [key]);
  return current;
}

/** The exact launch, as the owner confirms it: argv, workspace, env names, and
 * the value of `PATH` only. */
export function Confirmation({ value }: Readonly<{ value: Config }>) {
  const names = Object.keys(value.env).sort();
  return (
    <dl className="grid gap-2">
      <dt>Runs</dt>
      <dd>
        <code>{JSON.stringify([value.command, ...value.args])}</code>
      </dd>
      <dt>In</dt>
      <dd>
        <code>{JSON.stringify(value.workspace)}</code>
      </dd>
      <dt>Environment</dt>
      <dd>
        {names.length === 0
          ? "No extra variables."
          : names.map((name) => {
              const shown = shownValue(name, value.env[name] ?? "");
              return (
                <div key={name}>
                  <code>{shown === undefined ? name : `${name}=${shown}`}</code>
                </div>
              );
            })}
      </dd>
    </dl>
  );
}

const DEFAULT = "";
const SCOPE_GROUPS = [
  {
    label: "",
    options: [
      { value: "thread", label: "Each thread is its own session" },
      { value: "channel", label: "A channel's messages share one session" },
    ],
  },
];

/** One conversation in the History list. */
export type Conversation = Readonly<{
  key: string;
  channelId: string;
  root?: string;
  at: number;
  status?: "Working" | "Idle";
  /** The live session's id, which a transcript shows while it works. */
  session?: string;
  title?: string;
  /** Whether a transcript can be read: a saved or live harness session. */
  replayable: boolean;
}>;

/** What the tabs read from and ask of the runtime. */
export type TabsRuntime = Readonly<{
  subscribe(listener: () => void): () => void;
  conversations(agent: string): readonly Conversation[];
  /** Those among `rows` the owner may see. */
  readableRows(
    agent: string,
    rows: readonly Conversation[],
  ): readonly Conversation[];
  /** Tells when `readableRows` may answer differently. */
  subscribeChannels(agent: string, listener: () => void): () => void;
  /** Whether the agent's harness can replay its sessions; undefined until
   * known. */
  replays(agent: string): boolean | undefined;
  transcript(
    agent: string,
    key: string,
    signal: AbortSignal,
  ): Promise<(Transcript & { missing?: number }) | undefined>;
}>;

/** The model and effort pickers for `value`'s launch, from what its sessions
 * and Check have offered. A launch nothing has run yet offers only the
 * harness's own. */
function ModelFields({
  value,
  cache,
  onChange,
  disabled,
}: Readonly<{
  value: Config;
  cache: ModelCache;
  onChange(value: Config): void;
  disabled: boolean;
}>) {
  useSyncExternalStore(cache.subscribe, cache.snapshot);
  const { models } = picks(cache, value);
  const known = models.some((model) => model.id === value.model);
  const efforts = models.find((model) => model.id === value.model)?.efforts;
  const options = [
    { value: DEFAULT, label: "Harness default" },
    ...(value.model && !known
      ? [{ value: value.model, label: value.model }]
      : []),
    ...models.map((model) => ({ value: model.id, label: model.label })),
  ];
  return (
    <>
      <Select
        label="Model"
        variant="field"
        value={value.model}
        disabled={disabled}
        groups={[{ label: "", options }]}
        onValueChange={(model) => onChange({ ...value, model, effort: "" })}
      />
      {efforts && efforts.length > 0 && (
        <Select
          label="Thinking"
          variant="field"
          value={value.effort}
          disabled={disabled}
          groups={[
            {
              label: "",
              options: [
                { value: DEFAULT, label: "Harness default" },
                ...efforts.map((e) => ({ value: e.id, label: e.label })),
              ],
            },
          ]}
          onValueChange={(effort) => onChange({ ...value, effort })}
        />
      )}
    </>
  );
}

export function createTabs({
  check,
  signIn,
  cache,
  runtime,
}: Readonly<{
  /** Starts the saved, confirmed harness once and says what it found. */
  check(config: Config): Promise<string | SignInNeeded>;
  /** Signs the owner in to the saved harness; settles once the harness
   * answers or `signal` aborts. */
  signIn(
    agent: AgentKey,
    config: Config,
    methodId: string,
    signal: AbortSignal,
  ): Promise<void>;
  cache: ModelCache;
  runtime: TabsRuntime;
}>) {
  /** The New agent dialog's part: harness, command, workspace and
   * instructions. The command is confirmed later, in Settings. */
  function Create({
    config: raw,
    onChange,
    disabled,
  }: AgentCreateProps<Config>) {
    const value = readConfig(raw);
    return (
      <div className="grid gap-4">
        <Select
          label="Harness"
          variant="field"
          value={preset(value.preset)?.id ?? CUSTOM}
          disabled={disabled}
          groups={PRESET_GROUPS}
          onValueChange={(id) => onChange(withPreset(value, id))}
        />
        <Field
          label="Command"
          description="You confirm the exact command in the agent's settings before it runs."
        >
          <Input
            value={value.command}
            disabled={disabled}
            onValueChange={(command) =>
              onChange({ ...value, command, preset: CUSTOM })
            }
          />
        </Field>
        <Field label="Workspace" description="The folder the harness works in.">
          <Input
            value={value.workspace}
            disabled={disabled}
            onValueChange={(workspace) => onChange({ ...value, workspace })}
          />
        </Field>
        <AgentInstructions
          value={value.instructions}
          disabled={disabled}
          onChange={(instructions) => onChange({ ...value, instructions })}
        />
      </div>
    );
  }

  /** The compact model field: a new draft has no confirmed launch yet, so it
   * shows the harness's own. */
  function CreateModel({
    config: raw,
    onChange,
    disabled,
  }: AgentCreateProps<Config>) {
    return (
      <ModelFields
        value={readConfig(raw)}
        cache={cache}
        onChange={onChange}
        disabled={disabled}
      />
    );
  }

  const argvOf = (text: string) => (text === "" ? [] : text.split("\n"));

  function SettingsTab(props: AgentViewProps<Config>) {
    const { settingsHost, settingsSection } = props;
    // Split, Identity has who it is and Settings how it runs.
    const identity = settingsSection !== "runtime";
    const launch = settingsSection !== "identity";
    // A preset switch needs a new confirmation, even back to the same command.
    const [reset, setReset] = useState(false);
    const form = useSettingsForm(
      props,
      readConfig,
      SETTINGS,
      ({ approval, workspace }) =>
        (reset && approval !== "") ||
        // As New agent may have saved it. A save trims it, before confirming.
        workspace !== workspace.trim(),
    );
    // What the form shows is the last config that could be read.
    const { draft, setDraft, latest: saved } = form;
    const choosePreset = (id: string) => {
      setDraft(withPreset(draft, id));
      setReset(true);
    };
    // The draft's variables as typed, whose unfinished rows it can't hold. They
    // start over once it takes others, as when they change elsewhere.
    const [typed, setTyped] = useState(() => ({
      env: draft.env,
      rows: rowsOf(draft.env),
    }));
    let { rows } = typed;
    if (JSON.stringify(typed.env) !== JSON.stringify(draft.env)) {
      rows = rowsOf(draft.env);
      setTyped({ env: draft.env, rows });
    }
    const setRows = (next: Row[]) => {
      const env = envOf(next);
      setTyped({ env, rows: next });
      setDraft({ ...draft, env });
    };
    const [approving, setApproving] = useState(false);
    const busy = form.saving || approving;
    // The launch the dialog opened with. Another one arriving closes it, so
    // Confirm only ever approves what the owner asked to confirm.
    const [confirming, setConfirming] = useState<string>();
    if (confirming !== undefined && confirming !== launchOf(saved))
      setConfirming(undefined);
    const [confirmError, setConfirmError] = useState("");
    const [checking, setChecking] = useState(false);
    const [lastCheck, setChecked] = useState<{
      /** The saved launch it checked; another one's result is stale. */
      launch: string;
      ready: boolean;
      text: string;
      signIn?: SignInNeeded["signIn"];
    }>();
    // The sign-in running now, cancelled when the launch changes or the tab
    // closes, so it never reports on another one.
    const signing = useRef<
      { launch: string; controller: AbortController } | undefined
    >(undefined);
    // The method signing in now, and whether its Cancel has been pressed.
    const [signingWith, setSigningWith] = useState<string>();
    const signingIn = signingWith !== undefined;
    const [cancelling, setCancelling] = useState(false);
    const [signInError, setSignInError] = useState("");
    const [signInStatus, setSignInStatus] = useState("");
    // The method whose button takes focus back once Cancel has gone.
    const signInRow = useRef<HTMLDivElement>(null);
    const [refocus, setRefocus] = useState<string>();
    useEffect(() => {
      if (refocus === undefined) return;
      signInRow.current
        ?.querySelector<HTMLElement>(`[data-sign-in="${CSS.escape(refocus)}"]`)
        ?.focus();
      setRefocus(undefined);
    }, [refocus]);
    const savedLaunch = launchOf(saved);
    // A sign-in also ends when the confirmation of its launch changes.
    const signingKey = `${savedLaunch}\n${saved.approval}`;
    const checked = lastCheck?.launch === savedLaunch ? lastCheck : undefined;
    useEffect(
      () => () => {
        if (signing.current?.launch === signingKey)
          signing.current.controller.abort(new Error("Sign-in was cancelled"));
      },
      [signingKey],
    );
    // An edited field's problems wait until the owner leaves it or saves.
    const [left, setLeft] = useState<ReadonlySet<Part>>(new Set());
    const [submitted, setSubmitted] = useState(false);
    // Focus moving within a field's group doesn't leave it.
    const leave = (part: Part) => (event: FocusEvent) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null))
        return;
      if (!left.has(part)) setLeft(new Set([...left, part]));
    };
    // The env control to focus once rows re-render, after Add or Remove.
    const env = useRef<HTMLFieldSetElement>(null);
    // After a sign-in works its button goes with the result; Check stays,
    // and holds focus until it leaves, even while unsaved edits disable it.
    const checkButton = useRef<HTMLButtonElement>(null);
    const [focusCheck, setFocusCheck] = useState(false);
    useEffect(() => {
      if (focusCheck) checkButton.current?.focus();
    }, [focusCheck]);
    const [focusing, setFocusing] = useState<string>();
    useEffect(() => {
      if (focusing === undefined) return;
      env.current?.querySelector<HTMLElement>(focusing)?.focus();
      setFocusing(undefined);
    }, [focusing]);
    const current = useApproved(saved) && !reset;
    const edited: Config = {
      ...draft,
      // The saved one, whatever an earlier save that failed made of it.
      approval: reset ? "" : saved.approval,
      workspace: draft.workspace.trim(),
    };
    // The form also counts an edit undone since a save that failed, which may
    // still arrive. That needn't hold up confirming or checking what is saved.
    const configChanged = JSON.stringify(edited) !== JSON.stringify(saved);
    // One duplicate can break both checks, so each message shows once.
    const found = [...new Set([...problems(edited), ...rowProblems(rows)])];
    // Until then the field counts as saved, so stored problems show at once.
    const counted = (part: Part) => submitted || left.has(part);
    const shown = {
      ...edited,
      command: counted("command") ? edited.command : saved.command,
      args: counted("args") ? edited.args : saved.args,
      env: counted("env") ? edited.env : saved.env,
      workspace: counted("workspace") ? edited.workspace : saved.workspace,
    };
    const errorIn = (part: Part) =>
      [
        ...new Set([
          ...problemsIn(shown, part),
          ...(part === "env" && counted("env") ? rowProblems(rows) : []),
        ]),
      ].join(" ");
    const launchChanged = launchOf(edited) !== launchOf(saved);
    // Saving a launch the owner hasn't confirmed drops the approval.
    const submit = async () => {
      setSubmitted(true);
      // A Check still running would report on a launch no longer saved.
      // Identity hides the launch, so its problems can't block saving there.
      if ((launch && found.length > 0) || checking || signingIn) return;
      const saved = await form.submit(async () =>
        (await approved(edited)) ? edited : { ...edited, approval: "" },
      );
      if (!saved) return;
      setChecked(undefined);
      setReset(false);
      setSubmitted(false);
      setLeft(new Set());
    };
    const closeDialog = () => setConfirming(undefined);
    // Its failure stays in the dialog, where Confirm can be tried again.
    const confirm = async () => {
      setApproving(true);
      setConfirmError("");
      try {
        await form.write(() => approve(saved));
        closeDialog();
      } catch (reason) {
        setConfirmError(message(reason));
      } finally {
        setApproving(false);
      }
    };
    const runCheck = async () => {
      setChecking(true);
      setChecked(undefined);
      setSignInError("");
      setSignInStatus("");
      try {
        const result = await check(saved);
        setChecked(
          typeof result === "string"
            ? { launch: savedLaunch, ready: result === READY, text: result }
            : {
                launch: savedLaunch,
                ready: false,
                text: `${
                  result.signIn.length > 0
                    ? "Sign in before this harness can run."
                    : "This harness couldn't open a session. You may need to sign in with its own command."
                } ${result.reason}`.trim(),
                signIn: result.signIn,
              },
        );
      } catch (reason) {
        setChecked({
          launch: savedLaunch,
          ready: false,
          text: message(reason),
        });
      } finally {
        setChecking(false);
      }
    };
    const runSignIn = async (methodId: string) => {
      const controller = new AbortController();
      const run = { launch: signingKey, controller };
      signing.current = run;
      setFocusCheck(false);
      setSigningWith(methodId);
      setSignInError("");
      setSignInStatus("Waiting for you to finish signing in…");
      let succeeded = false;
      try {
        await signIn(props.agent.key, saved, methodId, controller.signal);
        // Check again only for the launch and tab that signed in.
        if (!controller.signal.aborted) {
          succeeded = true;
          const active = document.activeElement;
          if (
            !active ||
            active === document.body ||
            signInRow.current?.contains(active)
          )
            setFocusCheck(true);
          void runCheck();
        }
      } catch (reason) {
        if (!controller.signal.aborted) setSignInError(message(reason));
      } finally {
        if (signing.current === run) {
          signing.current = undefined;
          setSigningWith(undefined);
          setCancelling(false);
          setSignInStatus(
            controller.signal.aborted ? "Sign-in cancelled." : "",
          );
          // Only from Cancel: someone who moved on keeps their place.
          const active = document.activeElement;
          if (
            !succeeded &&
            (!active ||
              active === document.body ||
              active.hasAttribute("data-sign-in-cancel"))
          )
            setRefocus(methodId);
        }
      }
    };
    const removeRow = (index: number) => {
      const next = rows.filter((_, i) => i !== index);
      setRows(next);
      // The row that took its place, else the one before, else Add.
      const target = Math.min(index, next.length - 1);
      setFocusing(
        target < 0 ? "[data-env-add]" : `[data-env-remove="${target}"]`,
      );
    };
    return (
      <SettingsForm
        form={form}
        onSubmit={submit}
        disabled={checking || signingIn}
      >
        {identity && settingsHost?.typeControl?.(form.configChanged)}
        {launch && (
          <>
            {!saved.command && preset(saved.preset) && (
              <p role="status">
                Set up on this device: choose{" "}
                <Button
                  variant="ghost"
                  onClick={() => choosePreset(saved.preset)}
                >
                  Use {preset(saved.preset)?.title}
                </Button>{" "}
                to fill in its command, then save and confirm it.
              </p>
            )}
            {!saved.command &&
              saved.preset !== CUSTOM &&
              !preset(saved.preset) && (
                <p role="status">
                  This agent uses a harness this version of Buzz doesn't list.
                  Update Buzz, or enter its command.
                </p>
              )}
            <SettingConflict
              form={form}
              group="command"
              onUseLatest={() => setReset(false)}
            />
            <Select
              label="Harness"
              variant="field"
              value={preset(draft.preset)?.id ?? CUSTOM}
              groups={PRESET_GROUPS}
              onValueChange={choosePreset}
            />
            <Field
              label="Command"
              description="A program on your PATH or an absolute path. It runs without a shell."
              error={errorIn("command")}
            >
              <Input
                value={draft.command}
                onBlur={leave("command")}
                onValueChange={(command) =>
                  setDraft({ ...draft, command, preset: CUSTOM })
                }
              />
            </Field>
            <Field
              label="Arguments"
              description="One argument per line."
              error={errorIn("args")}
            >
              <Textarea
                value={draft.args.join("\n")}
                onBlur={leave("args")}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    args: argvOf(event.target.value),
                    preset: CUSTOM,
                  })
                }
              />
            </Field>
            <SettingConflict form={form} group="env" />
            <fieldset ref={env} className="grid gap-2" onBlur={leave("env")}>
              <legend>Environment</legend>
              <p>
                Extra variables for the harness. Values are hidden, except PATH.
              </p>
              {rows.map((row, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place.
                <div key={index} className="flex gap-2">
                  <Input
                    aria-label={`Name of ${rowLabel(row, index)}`}
                    data-env-name={index}
                    value={row.name}
                    onValueChange={(name) =>
                      setRows(replaced(rows, index, { ...row, name }))
                    }
                  />
                  <Input
                    aria-label={`Value of ${rowLabel(row, index)}`}
                    type={isPath(row.name.trim()) ? "text" : "password"}
                    value={row.value}
                    onValueChange={(value) =>
                      setRows(replaced(rows, index, { ...row, value }))
                    }
                  />
                  <Button
                    aria-label={`Remove ${rowLabel(row, index)}`}
                    data-env-remove={index}
                    onClick={() => removeRow(index)}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              <div>
                <Button
                  data-env-add=""
                  onClick={() => {
                    setRows([...rows, { name: "", value: "" }]);
                    setFocusing(`[data-env-name="${rows.length}"]`);
                  }}
                >
                  Add variable
                </Button>
              </div>
              {errorIn("env") && (
                <p role="alert" className="buzz-field-error">
                  {errorIn("env")}
                </p>
              )}
            </fieldset>
            <SettingConflict form={form} group="workspace" />
            <Field
              label="Workspace"
              description="The folder the harness works in. Use ~/ for your home folder."
              error={errorIn("workspace")}
            >
              <Input
                value={draft.workspace}
                onBlur={leave("workspace")}
                onValueChange={(workspace) => setDraft({ ...draft, workspace })}
              />
            </Field>
          </>
        )}
        {identity && (
          <>
            <SettingConflict form={form} group="model" />
            <ModelFields
              value={edited}
              cache={cache}
              disabled={false}
              onChange={({ model, effort }) =>
                setDraft({ ...draft, model, effort })
              }
            />
          </>
        )}
        {launch && (
          <>
            <SettingConflict form={form} group="scope" />
            <Select
              label="Sessions"
              variant="field"
              value={draft.scope}
              groups={SCOPE_GROUPS}
              onValueChange={(scope) =>
                setDraft({
                  ...draft,
                  scope: scope === "channel" ? "channel" : "thread",
                })
              }
            />
          </>
        )}
        {identity && (
          <>
            <SettingConflict form={form} group="instructions" />
            <AgentInstructions
              value={draft.instructions}
              disabled={false}
              description="Sent ahead of the first message of every session."
              onChange={(instructions) => setDraft({ ...draft, instructions })}
            />
          </>
        )}
        {launch && (
          <>
            <p>
              The harness also loads the MCP servers in its own configuration,
              next to the Buzz tools.
            </p>
            <p>
              {launchChanged
                ? "You changed the command. After you save, confirm it again before the agent can run."
                : current
                  ? "You confirmed this command."
                  : "This command needs your confirmation before the agent can run."}
            </p>
            {checked &&
              (checked.ready ? (
                <p role="status">{checked.text}</p>
              ) : (
                <p role="alert" className="buzz-field-error">
                  {checked.signIn
                    ? checked.text
                    : `Check failed: ${checked.text}`}
                </p>
              ))}
            {checked?.signIn && checked.signIn.length > 0 && (
              <>
                {signInError && (
                  <p role="alert" className="buzz-field-error">
                    Sign-in failed: {signInError}
                  </p>
                )}
                {/* Mounted empty with the methods, so its first text is
                    announced. */}
                <p role="status" className="empty:absolute">
                  {signInStatus}
                </p>
                <div ref={signInRow} className="flex flex-wrap gap-2">
                  {checked.signIn.map((method) => (
                    <Button
                      key={method.id}
                      data-sign-in={method.id}
                      // The pressed one stays focusable while it waits; the
                      // others leave Tab's way to Cancel until it ends. Then
                      // each takes focus back from Cancel even when disabled.
                      loading={signingWith === method.id}
                      focusableWhenDisabled={
                        !signingIn || signingWith === method.id
                      }
                      disabled={
                        form.unavailable ||
                        configChanged ||
                        !current ||
                        busy ||
                        checking ||
                        (signingIn && signingWith !== method.id)
                      }
                      title={method.description}
                      onClick={() => void runSignIn(method.id)}
                    >
                      Sign in: {method.name}
                    </Button>
                  ))}
                  {signingIn && (
                    <Button
                      data-sign-in-cancel
                      loading={cancelling}
                      onClick={() => {
                        setCancelling(true);
                        signing.current?.controller.abort(
                          new Error("Sign-in was cancelled"),
                        );
                      }}
                    >
                      Cancel
                    </Button>
                  )}
                </div>
              </>
            )}
            <div className="flex gap-2">
              <Button
                disabled={
                  form.unavailable ||
                  configChanged ||
                  current ||
                  problems(saved).length > 0
                }
                // Confirming disables it, and focus comes back here from the dialog.
                focusableWhenDisabled
                onClick={() => {
                  setConfirmError("");
                  setConfirming(launchOf(saved));
                }}
              >
                Confirm command
              </Button>
              <Button
                loading={checking}
                disabled={
                  form.unavailable ||
                  configChanged ||
                  !current ||
                  busy ||
                  signingIn
                }
                ref={checkButton}
                focusableWhenDisabled={focusCheck || undefined}
                onBlur={() => setFocusCheck(false)}
                onClick={runCheck}
              >
                Check
              </Button>
            </div>
            {confirming !== undefined && (
              <Dialog
                open
                preventClose={busy}
                onOpenChange={(open) => {
                  if (!open) closeDialog();
                }}
                title="Run this command?"
                description="This agent runs exactly this, with your permissions, each time it starts."
                actions={
                  <>
                    <Button disabled={busy} onClick={closeDialog}>
                      Cancel
                    </Button>
                    <Button
                      variant="prominent"
                      loading={busy}
                      onClick={confirm}
                    >
                      Confirm
                    </Button>
                  </>
                }
              >
                <Confirmation value={saved} />
                {confirmError && (
                  <p role="alert" className="buzz-field-error">
                    Couldn't save your confirmation: {confirmError}
                  </p>
                )}
              </Dialog>
            )}
          </>
        )}
      </SettingsForm>
    );
  }

  /** The agent's conversations on this device, each with its transcript
   * when the harness can replay it. */
  function HistoryTab({
    agent,
    conversation,
    initialTranscript,
    close,
    openConversation,
  }: AgentViewProps<Config>) {
    useClockFormat();
    const all = useSyncExternalStore(runtime.subscribe, () =>
      runtime.conversations(agent.key),
    );
    const [, refilter] = useReducer((count: number) => count + 1, 0);
    useEffect(
      () => runtime.subscribeChannels(agent.key, refilter),
      [agent.key],
    );
    const rows = runtime.readableRows(agent.key, all);
    const replays = useSyncExternalStore(runtime.subscribe, () =>
      runtime.replays(agent.key),
    );
    const label = (row: Conversation) =>
      row.title ||
      `${row.channelId.slice(0, 8)} · ${row.root ? `thread ${row.root.slice(0, 8)}` : "channel"}`;
    // The conversation the agent was opened from: its thread, else its channel.
    const at = (root?: string) =>
      rows.find(
        (row) =>
          row.replayable &&
          row.channelId === conversation?.channelId &&
          row.root === root,
      );
    const from =
      conversation &&
      (at(conversation.rootId) ?? (conversation.invocation ? undefined : at()));
    const transcript = useOpenTranscript(
      conversation,
      label,
      initialTranscript && { initial: from, ...initialTranscript },
      close,
    );
    const openTab = useContext(OpenTranscriptTab);
    const tab = useContext(TranscriptTab);
    const shown = tab?.row ? tabRow(rows, tab.row) : transcript.open;
    const open = shown?.key;
    // Read again once the open conversation's session changes, and as its
    // work starts and ends: never on a timer, since each read starts a
    // harness process.
    const openRow = rows.find((row) => row.key === open);
    const working = openRow?.status === "Working";
    return (
      <>
        {tab ? (
          !shown && (
            <p>
              {replays === false
                ? "This harness can't replay its transcripts."
                : "No transcript here right now."}
            </p>
          )
        ) : rows.length ? (
          <fieldset aria-label="Conversations" className="grid gap-2">
            {replays === false && (
              <p>This harness can't replay its transcripts.</p>
            )}
            <ul className="grid gap-1">
              {rows.map((row) => (
                <li key={row.key} className="flex items-center gap-2">
                  <span className="grow">
                    {label(row)}
                    {row.status ? ` · ${row.status}` : ""} ·{" "}
                    {formatItemTimestamp(row.at / 1000, { withTime: true })}
                  </span>
                  {replays !== false && row.replayable && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        if (!openTab(row)) transcript.show(row);
                      }}
                    >
                      Transcript
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </fieldset>
        ) : (
          <p>No conversations on this device yet.</p>
        )}
        {shown && (
          <PanelSubview
            key={shown.key}
            title={openRow ? label(shown) : "Transcript"}
            backLabel="Back to profile"
            onBack={transcript.back}
          >
            {/* Only the contents go while the owner can't read it, as during a
                reconnect: opening the panel again would take focus. */}
            {openRow ? (
              <TranscriptPanel
                agent={agent}
                read={(signal) =>
                  runtime.transcript(agent.key, shown.key, signal)
                }
                readKey={`${agent.key}\u0000${shown.key}`}
                readAgain={openRow.session ?? ""}
                working={working}
                refreshWhileWorking={false}
                openConversation={openConversation}
                reading="Reading the transcript…"
                failed="Could not read the transcript"
                missing={<p>This harness can't replay its transcripts.</p>}
                notes={(transcript) =>
                  !!transcript.missing && (
                    <p className="m-0 text-body-sm text-subtle">{MISSING}</p>
                  )
                }
              />
            ) : (
              <p>You can't read this conversation right now.</p>
            )}
          </PanelSubview>
        )}
      </>
    );
  }

  return { Create, CreateModel, SettingsTab, HistoryTab };
}
