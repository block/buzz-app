import * as React from "react";
import { timerState, type TimerState } from "../../features/agents/attention";
import { MIN_INTERVAL_SECS } from "../../features/agents/attention-objects";
import { validTime, validTimeZone } from "../../features/agents/calendar";
import { setAttention, type AgentRecord } from "../../features/agents/store";
import { formatItemTimestamp } from "../../shared/datetime";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog, type DialogProps } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { Input } from "../../shared/design-system/ui/Input";
import { Radio, RadioGroup } from "../../shared/design-system/ui/RadioGroup";
import { Select } from "../../shared/design-system/ui/Select";
import { problem, useAction } from "./actions";
import type { Agent, Watch } from "./model";
import { describe } from "./presentation";

export type Timer = Extract<Watch, { type: "timer" }>;
type Schedule = NonNullable<Timer["schedule"]>;

const UNITS = [
  { value: "seconds", label: "Seconds", seconds: 1 },
  { value: "minutes", label: "Minutes", seconds: 60 },
  { value: "hours", label: "Hours", seconds: 3_600 },
  { value: "days", label: "Days", seconds: 86_400 },
] as const;
type Unit = (typeof UNITS)[number]["value"];
const UNIT_GROUPS = [
  { label: "", options: UNITS.map(({ value, label }) => ({ value, label })) },
];
/** The longest interval a stored timer may have. */
const MAX_INTERVAL_SECS = 31_536_000;

type Draft = Readonly<{
  kind: "interval" | "schedule";
  every: string;
  unit: Unit;
  time: string;
  timeZone: string;
  runs: string;
  expires: string;
  /** An end time the owner did not touch is kept to the second. */
  expiresEdited: boolean;
  /** For an interval timer: keep its next run, or count from now as
   * `watch_rearm` does. */
  from: "keep" | "now";
}>;
type Problems = Partial<
  Record<"every" | "time" | "timeZone" | "runs" | "expires", string>
>;

const pad = (value: number) => String(value).padStart(2, "0");
/** `seconds` as a `datetime-local` value on this device's clock. */
function localInput(seconds: number) {
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function initial(timer: Timer): Draft {
  const interval = timer.interval_secs ?? 3_600;
  const unit =
    [...UNITS].reverse().find(({ seconds }) => interval % seconds === 0) ??
    UNITS[0];
  return {
    kind: timer.schedule ? "schedule" : "interval",
    every: String(interval / unit.seconds),
    unit: unit.value,
    time: timer.schedule?.time ?? "09:00",
    timeZone:
      timer.schedule?.time_zone ??
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    runs: timer.max_occurrences === null ? "" : String(timer.max_occurrences),
    expires: timer.expires_at === null ? "" : localInput(timer.expires_at),
    expiresEdited: false,
    from: "keep",
  };
}

/** The timer `draft` describes, or what is wrong with it. Everything the
 * dialog does not show, such as its prompt, destination, Interest and enabled
 * state, is kept, as `watch_update` keeps the fields it is not given. */
function build(
  timer: Timer,
  draft: Draft,
  used: number,
  now: number,
): { value?: Timer; problems: Problems } {
  const problems: Problems = {};
  const { interval_secs: _interval, schedule: _schedule, ...kept } = timer;
  let timing: { interval_secs: number } | { schedule: Schedule } | undefined;
  if (draft.kind === "interval") {
    const count = Number(draft.every);
    const seconds =
      count * (UNITS.find((unit) => unit.value === draft.unit)?.seconds ?? 60);
    if (!draft.every.trim() || !Number.isInteger(count) || count < 1)
      problems.every = "Enter a whole number.";
    else if (seconds < MIN_INTERVAL_SECS)
      problems.every = "A timer can run at most once a minute.";
    else if (seconds > MAX_INTERVAL_SECS)
      problems.every = "A timer must run at least once a year.";
    else timing = { interval_secs: seconds };
  } else {
    const timeZone = draft.timeZone.trim();
    if (!validTime(draft.time)) problems.time = "Enter a time such as 09:00.";
    if (!timeZone || !validTimeZone(timeZone))
      problems.timeZone = "Enter a time zone such as Australia/Hobart.";
    if (!problems.time && !problems.timeZone)
      timing = {
        // An unchanged schedule is kept as stored, so its next run stays.
        schedule:
          timer.schedule?.time === draft.time &&
          timer.schedule.time_zone === timeZone
            ? timer.schedule
            : {
                time: draft.time,
                ...(timer.schedule?.days ? { days: timer.schedule.days } : {}),
                time_zone: timeZone,
              },
      };
  }
  let max_occurrences = timer.max_occurrences;
  if (!draft.runs.trim()) max_occurrences = null;
  else {
    const runs = Number(draft.runs);
    if (!Number.isInteger(runs) || runs < 1)
      problems.runs = "Enter a whole number, or leave it empty for no limit.";
    else if (runs <= used)
      problems.runs = `It has run ${used} ${used === 1 ? "time" : "times"}. Allow more, or leave it empty for no limit.`;
    else max_occurrences = runs;
  }
  let expires_at = timer.expires_at;
  if (draft.expiresEdited) {
    if (!draft.expires) expires_at = null;
    else {
      const at = Math.floor(new Date(draft.expires).getTime() / 1000);
      if (Number.isNaN(at)) problems.expires = "Enter a date and time.";
      else if (at <= now) problems.expires = "Choose a time in the future.";
      else expires_at = at;
    }
  }
  if (!timing || Object.keys(problems).length) return { problems };
  const rearm =
    draft.from === "now" && draft.kind === "interval" && timer.enabled;
  return {
    value: {
      ...kept,
      ...timing,
      max_occurrences,
      expires_at,
      armed_at: rearm ? now : timer.armed_at,
    } as Timer,
    problems,
  };
}

/** The run state saving `value` would give the timer, by the store's own
 * rules, or why the store would refuse it. */
function after(
  agent: Agent,
  slug: string,
  value: Timer,
  now: number,
): { state?: TimerState | undefined; error?: string } {
  try {
    const record = setAttention(
      {
        pubkey: agent.key,
        attention: agent.attention,
        timers: agent.timers,
        config: undefined,
      } as AgentRecord,
      slug,
      value as Parameters<typeof setAttention>[2],
      now,
    );
    return { state: record.timers?.[slug] };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Lets the owner change when a timer runs without asking its agent. Saving
 * is refused if the timer changed after the dialog opened. */
export function TimerScheduleDialog({
  agent,
  slug,
  timer,
  paused,
  save,
  close,
  finalFocus,
}: {
  agent: Agent;
  slug: string;
  /** The timer as the dialog opened on it. */
  timer: Timer;
  /** Its Interest is paused, so it runs nothing until resumed. */
  paused: boolean;
  save(value: Timer): Promise<void>;
  close(): void;
  finalFocus: DialogProps["finalFocus"];
}) {
  const formId = React.useId();
  const action = useAction();
  const [draft, setDraft] = React.useState(() => initial(timer));
  const [tried, setTried] = React.useState(false);
  const update = (change: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...change }));
    action.reset();
  };
  const now = Math.floor(Date.now() / 1000);
  const saved = agent.timers[slug];
  // Without saved state, what was already due counts, as the store counts it.
  const current = timerState(timer, saved, now);
  const used = current.used;
  const { value, problems } = build(timer, draft, used, now);
  const shown: Problems = tried ? problems : {};
  const result = value && after(agent, slug, value, now);
  const before = describe(timer, now, saved, paused).title;
  const next =
    value && result?.state && describe(value, now, result.state, paused);
  // `watch_rearm` accepts times past what Date can hold, which cannot be
  // formatted, as `describe()` allows.
  const when = (at: number) =>
    Number.isNaN(new Date(at * 1000).getTime())
      ? undefined
      : formatItemTimestamp(at, { withTime: true, nowSeconds: now });
  // A run due at or after the stop time never starts, as the runner rules.
  const stopsFirst = (state: TimerState) =>
    value?.expires_at != null && state.nextDue >= value.expires_at;
  const runAt = (state: TimerState | false | undefined) =>
    !state
      ? undefined
      : stopsFirst(state)
        ? "Stops before then"
        : (when(state.nextDue) ?? "Date out of range");
  // Only an interval kept as an interval can keep its next run: a new
  // schedule always moves it to the schedule's next time.
  const canRearm =
    timer.enabled && !timer.schedule && draft.kind === "interval";
  const keep =
    canRearm &&
    value &&
    after(agent, slug, { ...value, armed_at: timer.armed_at }, now).state;
  const fresh =
    canRearm &&
    value &&
    after(agent, slug, { ...value, armed_at: now }, now).state;
  // The run state saving gives, while the timer would still run.
  const runs =
    timer.enabled && !paused && !next?.spent ? result?.state : undefined;
  const movedTo =
    runs && runs.nextDue !== current.nextDue ? when(runs.nextDue) : undefined;
  // Never promise a run the stop time prevents.
  const moved =
    runs && stopsFirst(runs)
      ? "It stops before its next run would start, so it won't run again."
      : movedTo
        ? `Saving moves the next run to ${movedTo}.`
        : undefined;
  const submit = () => {
    setTried(true);
    if (!value || result?.error) return;
    // Count from now as of the save, not as of the last render.
    const at = Math.floor(Date.now() / 1000);
    const final =
      value.armed_at === timer.armed_at ? value : { ...value, armed_at: at };
    void action.run(async () => {
      await save(final);
      close();
    });
  };
  return (
    <Dialog
      open
      title="Edit schedule"
      description={`Change when this timer wakes ${agent.name}. Its prompt, destination and runs so far stay the same.`}
      onOpenChange={(open) => !open && close()}
      preventClose={action.pending}
      finalFocus={finalFocus}
      footerGap="compact"
      actions={
        <>
          <Button disabled={action.pending} onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="prominent"
            loading={action.pending}
          >
            Save
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        className="attention-schedule-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label="Runs">
          <RadioGroup
            value={draft.kind}
            disabled={action.pending}
            onValueChange={(kind) => update({ kind: kind as Draft["kind"] })}
          >
            <Radio value="interval" label="On an interval" />
            <Radio
              value="schedule"
              label="At a time of day"
              description={
                timer.schedule?.days
                  ? "Keeps the days it runs on."
                  : "Every day, through daylight-saving changes."
              }
            />
          </RadioGroup>
        </Field>
        {draft.kind === "interval" ? (
          <div className="attention-schedule-pair">
            <Field label="Every" error={shown.every}>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                value={draft.every}
                disabled={action.pending}
                onValueChange={(every) => update({ every })}
              />
            </Field>
            <Select
              variant="field"
              label="Unit"
              value={draft.unit}
              groups={UNIT_GROUPS}
              disabled={action.pending}
              onValueChange={(unit) => update({ unit: unit as Unit })}
            />
          </div>
        ) : (
          <div className="attention-schedule-pair">
            <Field label="Time" error={shown.time}>
              <Input
                type="time"
                value={draft.time}
                disabled={action.pending}
                onValueChange={(time) => update({ time })}
              />
            </Field>
            <Field label="Time zone" error={shown.timeZone}>
              <Input
                value={draft.timeZone}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                disabled={action.pending}
                onValueChange={(timeZone) => update({ timeZone })}
              />
            </Field>
          </div>
        )}
        {canRearm && (
          <Field label="Next run">
            <RadioGroup
              value={draft.from}
              disabled={action.pending}
              onValueChange={(from) => update({ from: from as Draft["from"] })}
            >
              <Radio
                value="keep"
                label="Keep the next run"
                description={runAt(keep)}
              />
              <Radio
                value="now"
                label="Count from now"
                description={runAt(fresh)}
              />
            </RadioGroup>
          </Field>
        )}
        <Field
          label="Total runs"
          optional
          description={`Used ${used} so far. Leave empty for no limit.`}
          error={shown.runs}
        >
          <Input
            type="number"
            inputMode="numeric"
            min={used + 1}
            step={1}
            value={draft.runs}
            disabled={action.pending}
            onValueChange={(runs) => update({ runs })}
          />
        </Field>
        <Field
          label="Stops after"
          optional
          description="Leave empty to keep it running."
          error={shown.expires}
        >
          <Input
            type="datetime-local"
            value={draft.expires}
            disabled={action.pending}
            onValueChange={(expires) =>
              update({ expires, expiresEdited: true })
            }
          />
        </Field>
        <dl className="attention-expanded-meta text-body-sm">
          <div>
            <dt className="text-subtle">Now</dt>
            <dd>{before}</dd>
          </div>
          <div>
            <dt className="text-subtle">After saving</dt>
            <dd>{next?.title ?? "Fix the fields above to see it."}</dd>
          </div>
        </dl>
        {moved && <p className="text-body-sm">{moved}</p>}
        {!timer.enabled && (
          <p className="text-body-sm text-subtle">
            {`This timer is off and stays off. Ask ${agent.name} to set its next run.`}
          </p>
        )}
        {problem(tried && result?.error ? result.error : action.error)}
      </form>
    </Dialog>
  );
}
