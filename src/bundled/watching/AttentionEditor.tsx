import { TimeZonePicker } from "../../features/profiles/TimeZoneField";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { Field } from "../../shared/design-system/ui/Field";
import * as React from "react";
import {
  type AttentionObject,
  type TimerWatch,
  validateObject,
  zoneProblem,
  timerSpent,
  timerState,
} from "../../features/agents/attention";
import {
  WEEKDAYS,
  describeCalendar,
  nextCalendarOccurrence,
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
import { recurrence } from "./presentation";
import type { Agent } from "./model";

export type EditTarget = {
  object: AttentionObject;
  trigger: HTMLElement | null;
  label: string;
};
const units = [
  { label: "Days", value: "86400" },
  { label: "Hours", value: "3600" },
  { label: "Minutes", value: "60" },
  { label: "Seconds", value: "1" },
];

function Interval({
  timer,
  change,
}: {
  timer: TimerWatch;
  change(timer: TimerWatch): void;
}) {
  const seconds = timer.interval_secs ?? 0;
  const [choices] = React.useState(() =>
    seconds % 60 === 0 ? units.slice(0, -1) : units,
  );
  const [unit, setUnit] = React.useState(
    () => units.find((u) => seconds % Number(u.value) === 0)?.value ?? "1",
  );
  const [amount, setAmount] = React.useState(String(seconds / Number(unit)));
  if (timer.schedule) return null;
  function update(value: string, multiplier: string) {
    setAmount(value);
    setUnit(multiplier);
    if (!timer.schedule)
      change({
        ...timer,
        interval_secs: /^\d+$/.test(value)
          ? Number(value) * Number(multiplier)
          : 0,
      });
  }
  return (
    <div className="flex items-end gap-2">
      <Field label="Every">
        <Input
          autoFocus
          inputMode="numeric"
          value={amount}
          onChange={(e) => update(e.target.value, unit)}
        />
      </Field>
      <Select
        label="Unit"
        variant="field"
        groups={[{ label: "Units", options: choices }]}
        value={unit}
        onValueChange={(value) => update(amount, value)}
      />
    </div>
  );
}

function Schedule({
  timer,
  change,
}: {
  timer: TimerWatch;
  change(timer: TimerWatch): void;
}) {
  const [daily, setDaily] = React.useState(
    !timer.schedule?.days || timer.schedule.days.length === 7,
  );
  if (!timer.schedule) return <Interval timer={timer} change={change} />;
  const { schedule } = timer;
  const days = schedule.days ?? WEEKDAYS;
  return (
    <>
      <div className="flex flex-wrap gap-3">
        <Field label="Time">
          <Input
            autoFocus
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
      <Select
        label="Repeats"
        variant="field"
        groups={[
          {
            label: "Repeats",
            options: [
              { value: "all", label: "Every day" },
              { value: "some", label: "Selected days" },
            ],
          },
        ]}
        value={daily ? "all" : "some"}
        onValueChange={(option) => {
          setDaily(option === "all");
          if (option === "all")
            change({
              ...timer,
              schedule: { time: schedule.time, time_zone: schedule.time_zone },
            });
        }}
      />
      {!daily && (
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
  agent: Agent,
  slug: string,
  changed: boolean,
) {
  const now = Date.now() / 1000;

  const interest = agent.attention[`interest/${timer.interest_id}`]?.value;
  if (!timer.enabled) return "This timer will stay off.";
  if (interest?.type === "interest" && interest.paused)
    return "This Interest is paused.";
  if (!agent.attentionEnabled) return "Attention is off.";
  const next =
    timer.schedule && changed
      ? nextCalendarOccurrence(timer.schedule, Math.max(now, timer.armed_at))
      : timerState(timer, agent.timers[slug], now).nextDue;
  if (timer.expires_at !== null && next >= timer.expires_at)
    return "This timer expires before its next run.";
  if (next <= now && timer.schedule) return "The current run is overdue.";
  if (next <= now)
    return "The next run is overdue. The new interval starts after it runs.";
  const date = new Date(next * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: timer.schedule?.time_zone,
  });
  return timer.schedule
    ? `Next scheduled run: ${date} (${timer.schedule.time_zone})`
    : "The next run stays at " +
        date +
        ". The new interval starts after that run.";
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
  const latest = current?.value;
  const rebased =
    latest?.type === "interest" && draft.type === "interest"
      ? { ...latest, instructions: draft.instructions }
      : latest?.type === "timer" &&
          draft.type === "timer" &&
          latest.max_occurrences !== 1 &&
          latest.interest_id === draft.interest_id
        ? latest.schedule && draft.schedule
          ? { ...latest, schedule: draft.schedule }
          : !latest.schedule && !draft.schedule
            ? { ...latest, interval_secs: draft.interval_secs }
            : undefined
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
  const now = Date.now() / 1000;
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
              {!error && !unavailable && (
                <p className="text-subtle" role="status">
                  {preview(draft, agent, slug, dirty)}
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
          problem("This timer can no longer be rescheduled here.")}
        {problem(action.error)}
      </div>
    </Dialog>
  );
}
