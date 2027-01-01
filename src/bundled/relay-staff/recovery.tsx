import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { WarningCircleIcon } from "../../shared/design-system/icons";
import type {
  StaffOutcome,
  StaffRequest,
} from "../../features/relay-staff/contract";
import { describe, type useWrite } from "./session";

type Write<R extends StaffRequest, M> = ReturnType<typeof useWrite<R, M>>;

/**
 * The last finished attempt of `write`, from the write store, so it survives
 * leaving the screen. A held one (unconfirmed, or awaiting its verdict) gets
 * Send again, which resends the same request, and Discard. While Send again
 * is in flight the attempt it repeats stays shown, so focus stays on the
 * button. A success renders through `success`, if at all. With `heldOnly`,
 * a settled answer is left to the view's `onDone`, so it shows once.
 */
export function LastWrite<R extends StaffRequest, M = unknown>({
  write,
  what,
  success,
  heldOnly,
}: {
  write: Write<R, M>;
  /** Names the write, from what was sent and what the view saved with it. */
  what(sent: R, meta: M | undefined): string;
  success?(value: unknown, sent: R, recovery: ReactNode): ReactNode;
  heldOnly?: boolean;
}) {
  const { held, busy, frozen } = write;
  const last = useRef<{
    outcome: StaffOutcome<unknown>;
    sent: R;
    meta: M | undefined;
  }>(null);
  // Remember the last settled answer once it is on screen, so a resend of
  // that same request keeps showing it while it is in flight.
  useEffect(() => {
    if (!busy && held?.outcome && held.sent)
      last.current = {
        outcome: held.outcome,
        sent: held.sent,
        meta: held.meta,
      };
  }, [busy, held]);
  const shown = busy
    ? last.current?.sent === frozen
      ? last.current
      : null
    : held;
  const outcome = shown?.outcome;
  const sent = shown?.sent;
  if (!outcome || !sent || (heldOnly && !frozen)) return null;
  const recovery = frozen && (
    <>
      <Button size="sm" loading={busy} onClick={() => write.run()}>
        Send again
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={write.discard}>
        Discard
      </Button>
    </>
  );
  if (outcome.ok) return success?.(outcome.value, sent, recovery) ?? null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p
        className="flex items-center gap-1.5 text-body-sm text-danger"
        role="alert"
      >
        <WarningCircleIcon /> {what(sent, shown.meta)}:{" "}
        {describe(outcome.failure)}
      </p>
      {recovery}
    </div>
  );
}
