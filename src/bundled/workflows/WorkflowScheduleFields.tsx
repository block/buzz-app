import { useLingui } from "@lingui/react/macro";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { useId, useState } from "react";
import { Field } from "../../shared/design-system/ui/Field";
import { Radio, RadioGroup } from "../../shared/design-system/ui/RadioGroup";
import { Input } from "../../shared/design-system/ui/Input";
import { Select } from "../../shared/design-system/ui/Select";
import { CronExpressionInput } from "./CronExpressionInput";
import { parseDurationSeconds } from "./workflowDuration";
import type { TriggerConfig } from "./workflowFormTypes";
import {
  SCHEDULE_FREQUENCIES,
  SCHEDULE_FREQUENCY_LABELS,
  type ScheduleFormState,
  scheduleFormFromTrigger,
  scheduleTriggerFromForm,
  scheduleWeekdaysFromCronField,
} from "./workflowSchedule";

const WEEKDAYS: readonly [string, MessageDescriptor][] = [
  ["1", msg`Sunday`],
  ["2", msg`Monday`],
  ["3", msg`Tuesday`],
  ["4", msg`Wednesday`],
  ["5", msg`Thursday`],
  ["6", msg`Friday`],
  ["7", msg`Saturday`],
];

/** ISO weekday (1=Sunday); January 7, 2024 was a Sunday. */
function weekdayShort(locale: string, value: number) {
  return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(
    new Date(2024, 0, 6 + value),
  );
}

const MONTH_DAY_GROUPS = [
  {
    label: "",
    options: Array.from({ length: 31 }, (_, index) => {
      const day = String(index + 1);
      return { value: day, label: day };
    }),
  },
];

/** The relay's scheduler ticks once a minute, so it refuses shorter intervals. */
const MINIMUM_INTERVAL_SECONDS = 60;

function monthlyDayWarning(monthDay: string): MessageDescriptor | null {
  return Number(monthDay) > 28
    ? msg`This schedule won’t run in some months.`
    : null;
}

function intervalWarning(interval: string): MessageDescriptor | null {
  const seconds = parseDurationSeconds(interval);
  return seconds !== null && seconds < MINIMUM_INTERVAL_SECONDS
    ? msg`The relay requires intervals of at least 60 seconds.`
    : null;
}

/** Start a custom expression from the preset it replaces, not a blank row. */
function customCronSeed(schedule: ScheduleFormState): string {
  const currentTrigger = scheduleTriggerFromForm(schedule);
  if (currentTrigger.cron) return currentTrigger.cron;

  switch (currentTrigger.interval) {
    case "15m":
      return "*/15 * * * *";
    case "30m":
      return "*/30 * * * *";
    case "1h":
      return "0 * * * *";
    default:
      return "";
  }
}

export function WorkflowScheduleFields({
  disabled = false,
  onUpdate,
  trigger,
}: {
  disabled?: boolean;
  onUpdate: (trigger: TriggerConfig) => void;
  trigger: TriggerConfig;
}) {
  const { t, i18n } = useLingui();
  const id = useId();
  // A custom expression that happens to read as a preset stays on the custom
  // pane while it is being edited, instead of snapping back to that preset.
  const [forceCustomCron, setForceCustomCron] = useState(false);
  const parsedSchedule = scheduleFormFromTrigger(trigger);
  const schedule: ScheduleFormState = forceCustomCron
    ? {
        ...parsedSchedule,
        customCron: trigger.cron ?? parsedSchedule.customCron,
        frequency: "custom_cron",
      }
    : parsedSchedule;
  const updateSchedule = (updates: Partial<ScheduleFormState>) => {
    onUpdate(scheduleTriggerFromForm({ ...schedule, ...updates }));
  };
  const usesTime =
    schedule.frequency === "daily" ||
    schedule.frequency === "weekly" ||
    schedule.frequency === "monthly";
  const selectedWeekdays = new Set(
    scheduleWeekdaysFromCronField(schedule.weekday),
  );
  const monthWarning =
    schedule.frequency === "monthly"
      ? monthlyDayWarning(schedule.monthDay)
      : null;
  const legacyIntervalWarning =
    schedule.frequency === "custom_interval"
      ? intervalWarning(schedule.customInterval)
      : null;

  return (
    <div className="workflow-schedule">
      <Field label={t`Repeats`}>
        <RadioGroup
          value={schedule.frequency}
          disabled={disabled}
          onValueChange={(frequency) => {
            const isCustom = frequency === "custom_cron";
            setForceCustomCron(isCustom);
            updateSchedule({
              customCron: isCustom
                ? customCronSeed(schedule)
                : schedule.customCron,
              frequency,
            });
          }}
        >
          <div className="workflow-pill-grid">
            {SCHEDULE_FREQUENCIES.map((frequency) => (
              <div
                key={frequency}
                className="workflow-pill"
                data-span={frequency === "custom_cron" ? "2" : undefined}
              >
                <Radio
                  variant="card"
                  value={frequency}
                  disabled={disabled}
                  label={t(SCHEDULE_FREQUENCY_LABELS[frequency])}
                />
              </div>
            ))}
          </div>
        </RadioGroup>
      </Field>

      {schedule.frequency === "weekly" && (
        <fieldset className="workflow-pills">
          <legend className="buzz-field-label">{t`Repeat on`}</legend>
          <div className="workflow-pill-grid" data-columns="7">
            {WEEKDAYS.map(([value, label]) => {
              const inputId = `${id}-weekday-${value}`;
              return (
                <div key={value} className="workflow-pill" data-shape="round">
                  <input
                    type="checkbox"
                    className="sr-only workflow-pill-input"
                    id={inputId}
                    aria-label={t(label)}
                    value={value}
                    checked={selectedWeekdays.has(value)}
                    disabled={disabled}
                    onChange={() => {
                      const nextWeekdays = new Set(selectedWeekdays);
                      if (nextWeekdays.has(value)) {
                        // A weekly schedule needs at least one day.
                        if (nextWeekdays.size === 1) return;
                        nextWeekdays.delete(value);
                      } else {
                        nextWeekdays.add(value);
                      }
                      updateSchedule({
                        weekday: WEEKDAYS.map(([day]) => day)
                          .filter((day) => nextWeekdays.has(day))
                          .join(","),
                      });
                    }}
                  />
                  <label htmlFor={inputId} className="workflow-pill-label">
                    {weekdayShort(i18n.locale, Number(value))}
                  </label>
                </div>
              );
            })}
          </div>
        </fieldset>
      )}

      {schedule.frequency === "monthly" && (
        <div className="workflow-field">
          <Select
            variant="field"
            label={t`Day of month`}
            value={schedule.monthDay}
            groups={MONTH_DAY_GROUPS}
            disabled={disabled}
            onValueChange={(monthDay) => updateSchedule({ monthDay })}
          />
          {monthWarning && (
            <p role="status" className="text-body-sm text-warning">
              {t(monthWarning)}
            </p>
          )}
        </div>
      )}

      {usesTime && (
        <label htmlFor={`${id}-time`} className="workflow-field">
          {t`Run time (UTC)`}
          <Input
            id={`${id}-time`}
            type="time"
            value={schedule.time}
            disabled={disabled}
            onValueChange={(time) => updateSchedule({ time })}
          />
        </label>
      )}

      {schedule.frequency === "custom_cron" && (
        <CronExpressionInput
          disabled={disabled}
          value={schedule.customCron}
          onChange={(customCron) => updateSchedule({ customCron })}
        />
      )}

      {schedule.frequency === "custom_interval" && (
        <div className="workflow-field">
          <label htmlFor={`${id}-interval`}>{t`Existing interval`}</label>
          <Input
            id={`${id}-interval`}
            aria-describedby={`${id}-interval-help`}
            value={schedule.customInterval}
            autoCapitalize="off"
            autoCorrect="off"
            disabled={disabled}
            onValueChange={(customInterval) =>
              updateSchedule({ customInterval })
            }
          />
          <span
            id={`${id}-interval-help`}
            className="text-body-sm text-secondary"
          >
            {t`Keep this legacy interval or choose a repeat option above. All schedules use UTC.`}
          </span>
          {legacyIntervalWarning && (
            <p role="status" className="text-body-sm text-warning">
              {t(legacyIntervalWarning)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
