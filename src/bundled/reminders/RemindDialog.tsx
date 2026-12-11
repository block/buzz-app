import { useRef, useState } from "react";
import type { ChannelMessage } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { Select } from "../../shared/design-system/ui/Select";
import { Input } from "../../shared/design-system/ui/Input";
import { Textarea } from "../../shared/design-system/ui/Textarea";
import {
  CUSTOM_DEFAULT_TIME,
  closedForMessage,
  TIME_PRESETS,
  customDefaultDate,
  formatDue,
  messageTarget,
  parseCustomDateTime,
  savedForMessages,
  shiftedFrom,
  todayDateString,
} from "./model";
import { createFor, savingMessage } from "./saving";
import styles from "./Reminders.module.css";

/** "Remind me" for one message: a preset or custom time, plus an optional note. */
export function RemindDialog({
  message,
  session,
  close,
  onSaved,
}: {
  message: ChannelMessage;
  session: RelaySession;
  close(): void;
  /** Runs after a save lands with no label, new or reopened, with its id. */
  onSaved?: (id: string) => void;
}) {
  const fields = useRef<HTMLDivElement>(null);
  const [when, setWhen] = useState(TIME_PRESETS[0]?.label ?? "custom");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(customDefaultDate);
  const [time, setTime] = useState(CUSTOM_DEFAULT_TIME);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const custom = parseCustomDateTime(date, time);
  const problem = custom === null ? customTimeProblem(date, time) : undefined;
  const preset = TIME_PRESETS.find((item) => item.label === when);
  // Only for the form: a note goes with a new item, so it shows when the
  // message had none as the dialog opened. Submit reads the list again.
  const [hadItemAtOpen] = useState(() => {
    const state = session.reminders?.snapshot();
    return (
      !!state &&
      (savedForMessages(state).has(message.id) ||
        !!closedForMessage(state, message.id))
    );
  });
  const submit = async (notBefore: number) => {
    const reminders = session.reminders;
    if (!reminders || pending) return;
    setPending(true);
    setError(undefined);
    // Read now: the item may have been saved, completed or dismissed since
    // the dialog opened.
    const state = reminders.snapshot();
    const saved = savedForMessages(state).get(message.id);
    const closed = closedForMessage(state, message.id);
    const landing = savingMessage(reminders, message.id);
    try {
      // A message saved already gets the due time, not a second entry.
      if (saved?.length)
        await Promise.all(
          saved.map(({ id }) => reminders.snooze(id, notBefore)),
        );
      // One done or dismissed before reopens at the due time, in one write.
      else if (closed) {
        await reminders.snooze(closed.id, notBefore);
        if (closed.label === undefined) onSaved?.(closed.id);
      }
      // A save of it still landing gets the due time once it lands, rather
      // than a second item; the label that save asked for still lands on it.
      else if (landing) await reminders.snooze(await landing, notBefore);
      else {
        const id = await createFor(reminders, message.id, () =>
          reminders.create(messageTarget(message), notBefore, note),
        );
        onSaved?.(id);
      }
      close();
    } catch {
      setError("The reminder could not be saved. Try again.");
      setPending(false);
    }
  };
  return (
    <Dialog
      size="compact"
      open
      dismissOnOutsideClick={false}
      onOpenChange={(open) => !open && close()}
      preventClose={pending}
      initialFocus={(type) =>
        type === "touch" || window.matchMedia?.("(pointer: coarse)").matches
          ? (fields.current?.closest<HTMLElement>('[role="dialog"]') ?? null)
          : (fields.current?.querySelector<HTMLElement>('[role="combobox"]') ??
            null)
      }
      title="Remind me"
      description="Choose when to be reminded about this message."
      actions={
        <>
          <Button disabled={pending} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="prominent"
            loading={pending}
            disabled={pending || (!preset && custom === null)}
            onClick={() => {
              const at = preset ? preset.at() : parseCustomDateTime(date, time);
              if (at !== null) void submit(at);
            }}
          >
            Set reminder
          </Button>
        </>
      }
    >
      <div ref={fields} className={styles.form}>
        <Select
          label="When"
          variant="field"
          value={when}
          disabled={pending}
          onValueChange={setWhen}
          groups={[
            {
              label: "",
              options: [
                ...TIME_PRESETS.map((item) => ({
                  value: item.label,
                  label: item.label,
                })),
                { value: "custom", label: "Custom date & time" },
              ],
            },
          ]}
        />
        {when === "custom" && (
          <>
            <div className={styles.custom}>
              <Field
                label="Reminder date"
                error={problem?.field === "date" && problem.message}
              >
                <Input
                  type="date"
                  min={todayDateString()}
                  value={date}
                  disabled={pending}
                  onChange={(event) => setDate(event.target.value)}
                />
              </Field>
              <Field
                label="Reminder time"
                error={problem?.field === "time" && problem.message}
              >
                <Input
                  type="time"
                  value={time}
                  disabled={pending}
                  onChange={(event) => setTime(event.target.value)}
                />
              </Field>
            </div>
            {custom !== null && shiftedFrom(time, custom) && (
              <p role="status" className="text-body-sm text-subtle">
                That time is skipped by daylight saving. The reminder will be
                set for {formatDue(custom)}.
              </p>
            )}
          </>
        )}
        {!hadItemAtOpen && (
          <Field label="Note (optional)">
            <Textarea
              placeholder="What do you want to follow up on?"
              rows={2}
              maxLength={4096}
              value={note}
              disabled={pending}
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
        )}
        {error && (
          <p role="alert" className="text-body text-subtle">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

const unparsed = (local: string) => Number.isNaN(new Date(local).getTime());

/** Why a custom date and time can't be saved, and which field to fix. */
function customTimeProblem(date: string, time: string) {
  if (!date) return { field: "date", message: "Choose a date." } as const;
  if (!time) return { field: "time", message: "Choose a time." } as const;
  // Date inputs accept 5-digit years, which Date can't parse.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || unparsed(`${date}T00:00`))
    return { field: "date", message: "Enter a valid date." } as const;
  if (unparsed(`${date}T${time}`))
    return { field: "time", message: "Enter a valid time." } as const;
  if (date < todayDateString())
    return {
      field: "date",
      message: "That date has passed. Choose a later date.",
    } as const;
  return {
    field: "time",
    message: "That time has passed. Choose a later time.",
  } as const;
}
