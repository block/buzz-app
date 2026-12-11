import { ArrowSquareOutIcon } from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { EmptyState } from "../../shared/design-system/ui/EmptyState";
import type { OpenTarget } from "../navigation/targets";
import { sideWindow } from "./second-window";

/** Stands in for a screen only the main window can run, such as agent setup. */
export function OpenInMain({
  title,
  target,
}: {
  title: string;
  target: OpenTarget;
}) {
  return (
    <EmptyState
      icon={<ArrowSquareOutIcon size={20} aria-hidden="true" />}
      title={title}
      description="This runs in the main window, which keeps this device's agents and host access."
      action={
        <Button onClick={() => sideWindow.openInMain(target)}>
          Open in main window
        </Button>
      }
    />
  );
}
