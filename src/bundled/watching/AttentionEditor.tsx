import { CaretRightIcon } from "../../shared/design-system/icons";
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
  object?: AttentionObject;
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
  const [weekdays, setWeekdays] = React.useState(calendar.days ?? WEEKDAYS);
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
      setCalendar(timer.schedule);
      if (mode === "some") setWeekdays(timer.schedule.days ?? WEEKDAYS);
    }
    setMode(next);
    if (next === "interval")
      return updateInterval(duration.amount, duration.unit);
    const { time, time_zone } = timer.schedule ?? calendar;
    change(
      withTiming(timer, {
        time,
        time_zone,
        ...(next === "some" && weekdays.length !== 7 ? { days: weekdays } : {}),
      }),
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
  prior: TimerWatch | undefined,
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
    !!prior &&
    !prior.schedule &&
    (!state || state.armedAt === timer.armed_at);
  if (next <= now)
    return keepsWake
      ? "The next wake is overdue. The new interval starts after that wake."
      : "The next wake is overdue.";
  if (
    !timer.schedule &&
    (!prior || prior.schedule) &&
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
  return keepsWake && timer.interval_secs !== prior?.interval_secs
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
  const [slug] = React.useState(
    () => target.object?.slug ?? `interest/${crypto.randomUUID()}`,
  );
  const creating = !target.object;
  const id = slug.slice("interest/".length);
  const [name, setName] = React.useState("");
  const [base, setBase] = React.useState(target.object);
  const [instructions, setInstructions] = React.useState(
    target.object?.value.type === "interest"
      ? target.object.value.instructions
      : "",
  );
  const [expanded, expand] = React.useState<string>();
  const controls = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (expanded) controls.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);
  const [edits, setEdits] = React.useState<Record<string, Row>>({});
  const [failed, setFailed] = React.useState<Batch>();
  const recovery =
    failed && Object.keys(failed.attention).length > 1 ? failed : undefined;
  const notify = useToastNotification();
  const action = useAction();
  const now = Math.floor(Date.now() / 1000);
  const current = agent.attention[slug];
  const original = base?.value.type === "interest" ? base.value : undefined;
  const textChanged = instructions !== (original?.instructions ?? "");
  const interest = {
    ...(original ?? { type: "interest" as const, title: name.trim() }),
    instructions,
  };
  const expected: Batch["attentionExpected"] = { [slug]: base ?? null };
  const changes: Batch["attention"] = {};
  const removals: Batch["attention"] = {};
  if (creating || textChanged) changes[slug] = interest;
  function accepted(key: string) {
    return (
      failed?.attention[key] !== undefined &&
      equal(agent.attention[key]?.value ?? null, failed.attention[key])
    );
  }
  const changedParent = !equal(current, base) && !accepted(slug);
  if (
    !creating &&
    !recovery &&
    changedParent &&
    !textChanged &&
    !action.pending &&
    current?.value.type === "interest"
  ) {
    setBase(current);
    setInstructions(current.value.instructions);
  }
  const rows: Record<string, Row> = {};
  for (const object of Object.values(agent.attention)) {
    const timer = object.value;
    if (timer.type === "timer" && timer.interest_id === id)
      rows[object.slug] = { object, timer };
  }
  Object.assign(rows, edits);
  let conflict = false;
  let count = 0;
  const scheduleRows = Object.entries(rows).map(([key, row], index) => {
    const { object, removed } = row;
    const prior = object?.value.type === "timer" ? object.value : undefined;
    const timer = prior ? row.timer : { ...row.timer, armed_at: now };
    const changed =
      removed ||
      !prior ||
      timer.interval_secs !== prior.interval_secs ||
      !sameSchedule(timer.schedule, prior.schedule);
    const unavailable =
      prior &&
      (prior.max_occurrences === 1 ||
        agent.timers[key]?.delivery === "uncertain" ||
        timerSpent(prior, timerState(prior, agent.timers[key], now), now));
    if (!removed) count++;
    if (changed) {
      expected[key] = object ?? null;
      if (removed) removals[key] = null;
      else changes[key] = timer;
      if (
        unavailable ||
        (!equal(agent.attention[key], object) && !accepted(key))
      )
        conflict = true;
    }
    const error =
      removed || !changed
        ? undefined
        : timer.schedule && !timer.schedule.time
          ? "Enter a time."
          : timer.schedule?.days?.length === 0
            ? "Choose at least one day."
            : timer.interval_secs !== undefined &&
                (timer.interval_secs < 60 || timer.interval_secs > 31536000)
              ? "Choose an interval between one minute and 365 days."
              : (validateObject(key, timer) ?? zoneProblem(timer));
    const open = expanded === key;
    const title = error ? "Incomplete schedule" : recurrence(timer);
    function update(next?: Row) {
      const copy = { ...edits };
      if (next) copy[key] = next;
      else delete copy[key];
      setEdits(copy);
    }
    return {
      error,
      element: (
        <div key={key} className="grid min-w-0 gap-1">
          <div className="flex min-w-0 items-center justify-between gap-2">
            {unavailable || removed ? (
              <span className="wrap-anywhere">
                {title} {removed ? "(removed)" : "(read only)"}
              </span>
            ) : (
              <button
                type="button"
                className="attention-heading"
                aria-expanded={open}
                aria-label={`Schedule ${title}, row ${index + 1}`}
                onClick={() => expand(open ? undefined : key)}
              >
                <CaretRightIcon
                  size={16}
                  aria-hidden={true}
                  className={open ? "rotate-90" : ""}
                />
                <span className="wrap-anywhere">{title}</span>
              </button>
            )}
            {!unavailable && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`${removed ? "Undo removal of" : "Remove"} ${title}, row ${index + 1}`}
                onClick={() => {
                  update(
                    prior && (!removed || edits[key]?.timer !== prior)
                      ? { ...row, removed: !removed }
                      : undefined,
                  );
                  if (open) expand(undefined);
                }}
              >
                {removed ? "Undo" : "Remove"}
              </Button>
            )}
          </div>
          {!removed && timer.prompt !== CARD_PROMPT && (
            <p className="text-caption text-subtle wrap-anywhere">
              Uses custom instructions
              {open ? ` in addition to this card. ${timer.prompt}` : ""}
            </p>
          )}
          {open && !removed && !timer.channel && (
            <p className="text-caption text-subtle">
              Runs independently outside a conversation.
            </p>
          )}
          {open && !removed && !unavailable && !recovery && (
            <div ref={controls} className="grid min-w-0 gap-3">
              <Schedule
                key={JSON.stringify(object)}
                timer={timer}
                change={(next) =>
                  update(
                    prior &&
                      sameSchedule(prior.schedule, next.schedule) &&
                      prior.interval_secs === next.interval_secs
                      ? undefined
                      : { ...row, timer: next },
                  )
                }
              />
              {!error && (
                <p className="text-subtle" role="status">
                  {preview(timer, prior, agent, key, now)}
                </p>
              )}
            </div>
          )}
          {problem(error ?? "")}
        </div>
      ),
    };
  });
  const dirty = textChanged || !!name || Object.keys(edits).length > 0;
  useAgentSaveState(dirty, action.pending);
  const error =
    creating && !name.trim()
      ? "Enter a name."
      : !instructions.trim()
        ? "Enter instructions."
        : validateObject(slug, interest);
  function add() {
    const key = `watch/${crypto.randomUUID()}`;
    setEdits({
      ...edits,
      [key]: {
        timer: {
          type: "timer",
          interest_id: id,
          prompt: CARD_PROMPT,
          armed_at: now,
          enabled: true,
          max_occurrences: null,
          expires_at: null,
          schedule: {
            time: "09:00",
            time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
        },
      },
    });
    expand(key);
  }
  async function save() {
    // Keep the submitted IDs, versions and start times even if a relay
    // refresh changes row order or returns only some of the new records.
    const batch: Batch = recovery ?? {
      attentionExpected: expected,
      attention: { ...removals, ...changes },
    };
    try {
      await agents.save(
        agent.key,
        failed && equal(batch, failed)
          ? { ...batch, retryAttention: true }
          : batch,
      );
    } catch (reason) {
      setFailed(batch);
      throw reason;
    }
    notify(creating ? "Attention created." : "Changes saved.", "success");
    close();
  }

  const review =
    !recovery &&
    changedParent &&
    current?.value.type === "interest" &&
    !creating;
  const notice = conflict
    ? "A schedule changed or is no longer editable. Copy your changes and reopen this card."
    : changedParent
      ? review
        ? "Instructions changed. Review the current version below your schedules."
        : "This Attention changed. Copy your changes and reopen it."
      : action.error;
  return (
    <Dialog
      open
      title={creating ? "New Attention" : "Edit Attention"}
      size="medium"
      height="stable-tall"
      closeLabel="Close Attention editor"
      description={creating ? "Choose when this agent should wake." : label}
      onEscape={() => dirty}
      dismissOnOutsideClick={false}
      preventClose={action.pending}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      finalFocus={() =>
        trigger?.isConnected ? trigger : (fallback.current ?? false)
      }
      actions={
        <>
          {!action.pending && (notice || recovery) && (
            <div
              role="alert"
              className="min-w-0 basis-full text-body-sm text-danger wrap-anywhere"
            >
              {notice && <p className="max-h-20 overflow-auto">{notice}</p>}
              {recovery && (
                <p>
                  Some changes may already be saved. Closing won’t undo them.{" "}
                  {!conflict &&
                    !changedParent &&
                    "Retry to finish saving these changes, or close and reopen to make more edits."}
                </p>
              )}
            </div>
          )}
          <Button disabled={action.pending} onClick={close}>
            {recovery ? "Close" : "Cancel"}
          </Button>
          <Button
            variant="primary"
            loading={action.pending}
            disabled={
              !dirty ||
              !!error ||
              changedParent ||
              conflict ||
              scheduleRows.some((row) => row.error) ||
              (creating && !count)
            }
            onClick={() => void action.run(save)}
          >
            {action.error && !conflict && !changedParent
              ? "Retry save"
              : creating
                ? "Create"
                : "Save changes"}
          </Button>
        </>
      }
    >
      <fieldset
        disabled={action.pending || !!recovery}
        className="grid min-w-0 gap-3 text-body-sm"
      >
        {creating && (
          <Field label="Name">
            <Input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        )}
        <Field label="Instructions">
          <Textarea
            autoFocus={!creating}
            rows={3}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
          />
        </Field>
        {dirty && problem(error ?? "")}
        <h4 className="text-label">Schedules</h4>
        {scheduleRows.map((row) => row.element)}
        {!count && (
          <p role="status">
            {creating
              ? "Add a schedule to create this Attention."
              : "No scheduled wakes. This Attention and any other triggers will stay in place."}
          </p>
        )}
        <div>
          <Button size="sm" onClick={add}>
            Add schedule
          </Button>
        </div>
        {!action.pending && review && current?.value.type === "interest" && (
          <div className="grid gap-2 wrap-anywhere">
            <p>Current version: {current.value.instructions}</p>
            <Button
              onClick={() => {
                setBase(current);
                action.reset();
              }}
            >
              Keep my draft against this version
            </Button>
          </div>
        )}
      </fieldset>
    </Dialog>
  );
}

const CARD_PROMPT = "Follow the current Interest instructions.";
type Row = { object?: AttentionObject; timer: TimerWatch; removed?: boolean };
type Batch = {
  attentionExpected: Record<string, AttentionObject | null>;
  attention: Record<string, AttentionObject["value"] | null>;
};
function equal(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}
