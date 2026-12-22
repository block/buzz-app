import { TimeZonePicker } from "../../features/profiles/TimeZoneField";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { Field } from "../../shared/design-system/ui/Field";
import * as React from "react";
import {
  type AttentionObject,
  type TimerWatch,
  validateObject,
  zoneProblem,
  editedTimerState,
  interval,
  plural,
  UNITS,
  timerSpent,
  timerState,
} from "../../features/agents/attention";
import {
  WEEKDAYS,
  describeCalendar,
  type CalendarSchedule,
  sameSchedule,
} from "../../features/agents/calendar";
import { useAgentSaveState } from "../../features/agents/AgentSaveButton";
import type { Context } from "../../plugins/author";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { Input } from "../../shared/design-system/ui/Input";
import { Select } from "../../shared/design-system/ui/Select";
import { Textarea } from "../../shared/design-system/ui/Textarea";
import { problem, useAction } from "./actions";
import { recurrence, scheduledWake } from "./presentation";
import type { Agent } from "./model";

export type EditTarget = {
  object: AttentionObject;
  trigger: HTMLElement | null;
  label: string;
};
function withTiming(
  timer: TimerWatch,
  timing: CalendarSchedule | number,
): TimerWatch {
  const { schedule: _schedule, interval_secs: _seconds, ...rest } = timer;
  return typeof timing === "number"
    ? { ...rest, interval_secs: timing }
    : { ...rest, schedule: timing };
}

function Schedule({
  timer,
  change,
}: {
  timer: TimerWatch;
  change(timer: TimerWatch): void;
}) {
  const [calendar, setCalendar] = React.useState<CalendarSchedule>(
    () =>
      timer.schedule ?? {
        time: "09:00",
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
  );
  const [selected, setSelected] = React.useState<CalendarSchedule | undefined>(
    timer.schedule?.days ? timer.schedule : undefined,
  );
  const [duration, setDuration] = React.useState(() => {
    const { count, size } = interval(timer.interval_secs ?? 3600);
    return { amount: String(count), unit: String(size) };
  });
  const [switched, setSwitched] = React.useState(false);
  const [mode, setMode] = React.useState(
    !timer.schedule
      ? "interval"
      : calendar.days && calendar.days.length < 7
        ? "some"
        : "all",
  );
  function updateInterval(amount: string, unit: string) {
    setDuration({ amount, unit });
    change(
      withTiming(
        timer,
        /^\d+$/.test(amount) ? Number(amount) * Number(unit) : 0,
      ),
    );
  }
  function switchMode(next: string) {
    setSwitched(true);
    if (timer.schedule) {
      if (mode === "some") setSelected(timer.schedule);
      else setCalendar(timer.schedule);
    }
    setMode(next);
    if (next === "interval")
      return updateInterval(duration.amount, duration.unit);
    const { time, time_zone } = calendar;
    const schedule =
      next === "some"
        ? (selected ?? timer.schedule ?? calendar)
        : { time, time_zone };
    change(
      withTiming(
        timer,
        schedule.days?.length === 7
          ? { time: schedule.time, time_zone: schedule.time_zone }
          : schedule,
      ),
    );
  }
  const repeats = (
    <Select
      label="Repeats"
      variant="field"
      groups={[
        {
          label: "Repeats",
          options: [
            { value: "all", label: "Every day" },
            { value: "some", label: "Selected days" },
            { value: "interval", label: "At an interval" },
          ],
        },
      ]}
      value={mode}
      onValueChange={switchMode}
    />
  );
  if (!timer.schedule)
    return (
      <>
        {repeats}
        <div className="flex items-end gap-2">
          <Field label="Every">
            <Input
              autoFocus={!switched}
              inputMode="numeric"
              value={duration.amount}
              onChange={(e) => updateInterval(e.target.value, duration.unit)}
            />
          </Field>
          <Select
            label="Unit"
            variant="field"
            groups={[
              {
                label: "Units",
                options: UNITS.map(([name, size]) => ({
                  label: `${name[0]?.toUpperCase()}${name.slice(1)}s`,
                  value: String(size),
                })),
              },
            ]}
            value={duration.unit}
            onValueChange={(unit) => updateInterval(duration.amount, unit)}
          />
        </div>
      </>
    );
  const { schedule } = timer;
  const days = schedule.days ?? WEEKDAYS;
  return (
    <>
      {repeats}
      <div className="flex flex-wrap gap-3">
        <Field label="Time">
          <Input
            autoFocus={!switched}
            type="time"
            value={schedule.time}
            onChange={(e) =>
              change({
                ...timer,
                schedule: { ...schedule, time: e.target.value },
              })
            }
          />
        </Field>
        <div className="min-w-0 flex-auto">
          <TimeZonePicker
            shown={schedule.time_zone}
            onChange={(zone) =>
              change({ ...timer, schedule: { ...schedule, time_zone: zone } })
            }
          />
        </div>
      </div>
      {mode === "some" && (
        <fieldset className="grid gap-2">
          <legend>Repeat on</legend>
          <div className="flex flex-wrap gap-3">
            {WEEKDAYS.map((day, index) => (
              <Checkbox
                key={day}
                aria-label={
                  [
                    "Sunday",
                    "Monday",
                    "Tuesday",
                    "Wednesday",
                    "Thursday",
                    "Friday",
                    "Saturday",
                  ][index]
                }
                label={day[0]?.toUpperCase() + day.slice(1)}
                checked={days.includes(day)}
                onCheckedChange={(checked) => {
                  const selected = WEEKDAYS.filter((d) =>
                    d === day ? checked : days.includes(d),
                  );
                  change({
                    ...timer,
                    schedule: {
                      time: schedule.time,
                      time_zone: schedule.time_zone,
                      ...(selected.length === 7 ? {} : { days: selected }),
                    },
                  });
                }}
              />
            ))}
          </div>
        </fieldset>
      )}
    </>
  );
}

function preview(
  timer: TimerWatch,
  prior: TimerWatch,
  agent: Agent,
  slug: string,
  now: number,
) {
  const state = agent.timers[slug];
  if (state?.delivery === "handing-off")
    return "A wake is already in progress. Saving won’t cancel it.";
  const interest = agent.attention[`interest/${timer.interest_id}`]?.value;
  if (!timer.enabled) return "This timer will stay off.";
  if (interest?.type === "interest" && interest.paused)
    return "This Interest is paused.";
  if (!agent.attentionEnabled) return "Attention is off.";
  const result = editedTimerState(timer, state, now, prior);
  const next = result.nextDue;
  if (timer.expires_at !== null && next >= timer.expires_at)
    return "This timer expires before its next wake.";
  if (timerSpent(timer, result, now)) return "No wakes remain on this timer.";
  const keepsWake =
    !timer.schedule &&
    !prior.schedule &&
    (!state || state.armedAt === timer.armed_at);
  if (next <= now)
    return keepsWake
      ? "The next wake is overdue. The new interval starts after that wake."
      : "The next wake is overdue.";
  if (
    !timer.schedule &&
    prior.schedule &&
    next === now + timer.interval_secs &&
    timer.armed_at <= now
  ) {
    const { count, unit } = interval(timer.interval_secs);
    return `Next scheduled wake: ${plural(count, unit)} after saving.`;
  }
  const zone =
    timer.schedule?.time_zone ??
    Intl.DateTimeFormat().resolvedOptions().timeZone;
  const date = new Date(next * 1000);
  if (!Number.isFinite(date.getTime()))
    return "The next wake is outside the supported date range.";
  const when = scheduledWake(next, zone);
  return keepsWake && timer.interval_secs !== prior.interval_secs
    ? `Next wake stays at ${when}. The new interval starts after that wake.`
    : `Next scheduled wake: ${when}.`;
}

export function AttentionEditor({
  target,
  agent,
  agents,
  close,
  fallback,
}: {
  target: EditTarget;
  agent: Agent;
  agents: Context["agents"];
  close(): void;
  fallback: React.RefObject<HTMLElement | null>;
}) {
  const { trigger, label } = target;
  const [object, setObject] = React.useState(target.object);
  const notify = useToastNotification();
  const { slug, value } = object;
  const [draft, setDraft] = React.useState(value);
  const action = useAction();
  const current = agent.attention[slug];
  const conflict = JSON.stringify(current) !== JSON.stringify(object);
  const now = Math.floor(Date.now() / 1000);
  const latest = current?.value;
  const rebased =
    latest?.type === "interest" && draft.type === "interest"
      ? { ...latest, instructions: draft.instructions }
      : latest?.type === "timer" &&
          draft.type === "timer" &&
          value.type === "timer" &&
          latest.armed_at === value.armed_at &&
          latest.max_occurrences !== 1 &&
          agent.timers[slug]?.delivery !== "uncertain" &&
          !timerSpent(
            latest,
            timerState(latest, agent.timers[slug], now),
            now,
          ) &&
          latest.interest_id === draft.interest_id
        ? withTiming(latest, draft.schedule ?? draft.interval_secs)
        : undefined;
  const dirty =
    draft.type === "timer" && value.type === "timer"
      ? draft.interval_secs !== value.interval_secs ||
        !sameSchedule(draft.schedule, value.schedule)
      : draft !== value && JSON.stringify(draft) !== JSON.stringify(value);
  useAgentSaveState(dirty, action.pending);
  if (!dirty && !action.pending && conflict && current && rebased) {
    setObject(current);
    setDraft(current.value);
  }
  const unavailable =
    value.type === "timer" &&
    (agent.timers[slug]?.delivery === "uncertain" ||
      timerSpent(value, timerState(value, agent.timers[slug], now), now));
  const error =
    draft.type === "timer" && draft.schedule && !draft.schedule.time
      ? "Enter a time."
      : draft.type === "timer" &&
          draft.interval_secs !== undefined &&
          dirty &&
          (draft.interval_secs < 60 || draft.interval_secs > 31536000)
        ? "Choose an interval between one minute and 365 days."
        : draft.type === "interest" && !draft.instructions.trim()
          ? "Enter instructions."
          : draft.type === "timer" && draft.schedule?.days?.length === 0
            ? "Choose at least one day."
            : (validateObject(slug, draft) ?? zoneProblem(draft));
  const title =
    draft.type === "interest" ? "Edit instructions" : "Edit schedule";
  const cancel = () => {
    if (!action.pending) close();
  };
  return (
    <Dialog
      open
      title={title}
      size={draft.type === "interest" ? "wide" : "default"}
      description={
        value.type === "timer" ? `${label}, ${recurrence(value)}` : label
      }
      onEscape={() => dirty}
      dismissOnOutsideClick={false}
      preventClose={action.pending}
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
      finalFocus={() =>
        trigger?.isConnected ? trigger : (fallback.current ?? false)
      }
      actions={
        <>
          <Button disabled={action.pending} onClick={cancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={action.pending}
            disabled={!dirty || !!error || conflict || unavailable}
            onClick={() =>
              void action.run(async () => {
                await agents.save(agent.key, {
                  attentionExpected: { [slug]: object },
                  attention: { [slug]: draft },
                });
                notify(
                  draft.type === "interest"
                    ? "Instructions saved."
                    : "Schedule saved.",
                  "success",
                );
                close();
              })
            }
          >
            {draft.type === "interest" ? "Save instructions" : "Save schedule"}
          </Button>
        </>
      }
    >
      <div className="grid min-w-0 gap-3 text-body-sm">
        <fieldset disabled={action.pending} className="grid min-w-0 gap-3">
          {draft.type === "interest" && (
            <>
              <Textarea
                autoFocus
                aria-label="Instructions"
                rows={14}
                value={draft.instructions}
                onChange={(e) =>
                  setDraft({ ...draft, instructions: e.target.value })
                }
              />
              <p className="text-subtle">
                Markdown supported. Changes apply on the next wake. Schedules
                stay the same.
              </p>
            </>
          )}
          {draft.type === "timer" && (
            <>
              <Schedule
                key={JSON.stringify(value)}
                timer={draft}
                change={setDraft}
              />
              {!error &&
                !unavailable &&
                !conflict &&
                value.type === "timer" && (
                  <p className="text-subtle" role="status">
                    {preview(draft, value, agent, slug, now)}
                  </p>
                )}
            </>
          )}
        </fieldset>
        {problem(error ?? "")}
        {!action.pending && conflict && (
          <div role="alert" className="grid gap-2">
            <p>
              {current
                ? "This was updated after you opened it. Nothing was saved. Review the current version before continuing."
                : "This item was removed. You can still copy your draft."}
            </p>
            {dirty && current && rebased && (
              <Button
                onClick={() => {
                  setObject(current);
                  setDraft(rebased);
                  action.reset();
                }}
              >
                Keep my draft against this version
              </Button>
            )}
            {current && (
              <div className="whitespace-pre-wrap wrap-anywhere">
                Current version:{" "}
                {current.value.type === "interest"
                  ? current.value.instructions
                  : current.value.type === "timer"
                    ? current.value.schedule
                      ? describeCalendar(current.value.schedule)
                      : `Every ${current.value.interval_secs} seconds`
                    : current.value.type}
              </div>
            )}
          </div>
        )}
        {unavailable &&
          problem(
            agent.timers[slug]?.delivery === "uncertain"
              ? "Delivery is uncertain. This timer can’t be rescheduled."
              : "This timer has expired or has no wakes left.",
          )}
        {problem(action.error)}
      </div>
    </Dialog>
  );
}
