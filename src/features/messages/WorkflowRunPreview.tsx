import { useRef, type ReactNode } from "react";
import { LightningIcon } from "../../shared/design-system/icons";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { formatFullTimestamp } from "../../shared/datetime";
import { useLocalDay } from "../../shared/use-local-day";
import type { WorkflowRun } from "./activity-groups";
import { ActivityDisclosure } from "./ActivityDisclosure";
import { useActivityFocusHandoff } from "./use-activity-focus-handoff";
import styles from "./Messages.module.css";

/** One quiet line for consecutive workflow messages. Opening it lists each
 * one as its own line. */
export function WorkflowRunPreview({
  run,
  expanded,
  onToggle,
  renderHistory,
}: {
  run: WorkflowRun;
  expanded: boolean;
  onToggle: () => void;
  renderHistory: (row: WorkflowRun["workflow"][number]) => ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const last = run.workflow.at(-1);
  // The button's name carries the full date, so it follows time zone changes.
  useLocalDay();
  useActivityFocusHandoff(container);
  if (!last) return null;
  const summary = `${run.workflow.length} workflow messages`;
  return (
    // Closed, this line stands in for the latest message, so a reader at the
    // bottom catches up; opened, that message's own row does.
    <div data-preview-message-id={expanded ? undefined : last.id}>
      <ActivityDisclosure
        container={container}
        expanded={expanded}
        onToggle={onToggle}
        label={`${expanded ? "Collapse" : "Show"} ${summary}. Latest ${formatFullTimestamp(last.createdAt)}`}
        icon={
          <span className={styles.audienceAvatar}>
            <Avatar
              alt=""
              fallback="Workflow"
              fallbackContent={<LightningIcon size={12} />}
              size="fill"
              shape="squircle"
            />
          </span>
        }
        summary={summary}
      >
        {run.workflow.map((row) => (
          <div key={row.id}>{renderHistory(row)}</div>
        ))}
      </ActivityDisclosure>
    </div>
  );
}
