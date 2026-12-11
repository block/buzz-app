import { useSyncExternalStore } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { MenuItem } from "../../shared/design-system/ui/Menu";
import { SplitButton } from "../../shared/design-system/ui/SplitButton";
import { DownloadIcon } from "../../shared/design-system/icons";
import type { Updates } from "./updates";

/** Top-bar restart action, shown while a downloaded update is ready, scheduled
 * for when agents are idle, or installing. */
export function UpdateAction({ updates }: { updates: Updates }) {
  const status = useSyncExternalStore(
    updates.subscribe,
    updates.snapshot,
    updates.snapshot,
  );
  const working = useSyncExternalStore(
    updates.subscribe,
    updates.workingCount,
    updates.workingCount,
  );
  const { state } = status;
  if (state !== "ready" && state !== "scheduled" && state !== "installing")
    return null;
  const action = status.isOlder
    ? `Install older version ${status.version}`
    : `Update to ${status.version}`;
  // While busy, name the step so a newer release found on click is explained.
  const busy =
    state === "installing"
      ? {
          checking: "Checking for updates",
          downloading: `Downloading ${status.version}`,
          installing: "Updating Buzz",
        }[status.step]
      : null;
  const label =
    state === "installing"
      ? (busy ?? "Updating Buzz")
      : actionLabel(state, action, working);
  // The spinner hides the label, so it shows only for the install itself.
  const preparing = state === "installing" && status.step !== "installing";
  const busyProps = {
    "aria-label": label,
    title: label,
    loading: state === "installing" && !preparing,
    disabled: preparing,
    focusableWhenDisabled: preparing || undefined,
    "aria-busy": preparing || undefined,
    onClick: () => void updates.installAndRelaunch(status),
  };
  const content = (
    <>
      <DownloadIcon size={16} />
      {busy ? `${busy}…` : state === "scheduled" ? "Scheduled" : action}
    </>
  );
  // An app without agents has nothing to wait for. Otherwise the same split
  // button stays mounted from ready through installing, so focus stays on it.
  if (!updates.idleOptionAvailable())
    return (
      <Button type="button" size="sm" variant="prominent" {...busyProps}>
        {content}
      </Button>
    );
  return (
    <SplitButton
      size="sm"
      variant="prominent"
      {...busyProps}
      menuLabel="More update options"
      menu={
        state === "scheduled" ? (
          <MenuItem onClick={updates.cancelScheduled}>
            Cancel scheduled update
          </MenuItem>
        ) : (
          <MenuItem onClick={updates.installWhenIdle}>
            Update when agents are idle
          </MenuItem>
        )
      }
    >
      {content}
    </SplitButton>
  );
}

function actionLabel(
  state: "ready" | "scheduled",
  action: string,
  working: number,
) {
  const agents = working === 1 ? "1 agent" : `${working} agents`;
  if (state === "scheduled")
    return working > 0
      ? `${action} when agents are idle; ${agents} working. Restart Buzz now to install`
      : `${action} when agents are idle. Restart Buzz now to install`;
  return working > 0
    ? `${action}. Restarting Buzz now interrupts ${agents}`
    : `${action}. Buzz will restart.`;
}
