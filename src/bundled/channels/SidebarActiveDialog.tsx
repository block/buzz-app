import { useId, useState, type RefObject } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { Select } from "../../shared/design-system/ui/Select";
import { Input } from "../../shared/design-system/ui/Input";
import {
  DEFAULT_ACTIVE_WINDOW_SECONDS,
  MAX_ACTIVE_WINDOW_SECONDS,
} from "../../features/relay/sidebar-preferences";

const MAX_DAYS = MAX_ACTIVE_WINDOW_SECONDS / 86400;
const MAX_ITEMS = Number.MAX_SAFE_INTEGER - 1;

/**
 * A custom activity window or workspace item limit. The draft stays local until
 * Apply; a failed save keeps the entered value and shows why.
 */
export function SidebarActiveDialog({
  seconds = DEFAULT_ACTIVE_WINDOW_SECONDS,
  apply,
  itemLimit,
  close,
  finalFocus,
}: {
  seconds?: number | undefined;
  apply?: ((seconds: number) => unknown) | undefined;
  itemLimit?:
    | {
        count?: number | undefined;
        startWithDays: boolean;
        apply: (count: number) => unknown;
      }
    | undefined;
  close: () => void;
  finalFocus: RefObject<HTMLButtonElement | null>;
}) {
  const formId = useId();
  const [unit, setUnit] = useState<"items" | "days">(
    itemLimit && !itemLimit.startWithDays ? "items" : "days",
  );
  const [daysDraft, setDaysDraft] = useState(String(seconds / 86400));
  const [itemsDraft, setItemsDraft] = useState(String(itemLimit?.count ?? 5));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const draft = unit === "items" ? itemsDraft : daysDraft;
  const value = Number(draft);
  const max = unit === "items" ? MAX_ITEMS : MAX_DAYS;
  const valid =
    draft.trim() !== "" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= max;
  const submit = async () => {
    if (pending) return;
    if (!valid) {
      setError(
        unit === "items"
          ? "Enter a positive whole number of items."
          : `Enter a whole number of days from 1 to ${MAX_DAYS}.`,
      );
      return;
    }
    setPending(true);
    setError("");
    try {
      if (unit === "items" && itemLimit) await itemLimit.apply(value);
      else await apply?.(value * 86400);
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      size="compact"
      open
      title={itemLimit ? "Custom filter" : "Active in the last"}
      footerGap="compact"
      onOpenChange={(open) => !open && close()}
      preventClose={pending}
      finalFocus={finalFocus}
      actions={
        <>
          <Button disabled={pending} onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="prominent"
            loading={pending}
          >
            Apply
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className={itemLimit ? "flex flex-col gap-3" : undefined}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {itemLimit && apply && (
          <Select
            label="Filter by"
            variant="field"
            value={unit}
            disabled={pending}
            groups={[
              {
                label: "",
                options: [
                  { value: "items", label: "Item count" },
                  { value: "days", label: "Active in the last" },
                ],
              },
            ]}
            onValueChange={(next) => {
              setUnit(next === "items" ? "items" : "days");
              setError("");
            }}
          />
        )}
        <Field
          label={unit === "items" ? "Items" : "Days"}
          error={error || undefined}
        >
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            max={max}
            step={1}
            value={draft}
            autoFocus
            disabled={pending}
            onFocus={(event) => event.currentTarget.select()}
            onValueChange={(next) => {
              if (unit === "items") setItemsDraft(next);
              else setDaysDraft(next);
              setError("");
            }}
          />
        </Field>
        {pending && (
          <p role="status" className="sr-only">
            Saving filter and waiting for confirmation…
          </p>
        )}
      </form>
    </Dialog>
  );
}
