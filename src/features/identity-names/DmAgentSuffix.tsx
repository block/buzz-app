import { Fragment } from "react";
import type { DmDisambiguatingAgent } from "./participant-order";
import styles from "./DmAgentSuffix.module.css";

/** Muted agent suffix shown after a DM's people-only label when two visible DMs
 * share that label. Archived agents render with a strikethrough and an
 * accessible `(archived)` note. */
export function DmAgentSuffix({
  agents,
}: {
  agents: readonly DmDisambiguatingAgent[];
}) {
  return (
    <span className={styles.agents} data-dm-agents="">
      {"· "}
      {agents.map((agent, index) => (
        <Fragment key={agent.id}>
          {index > 0 && ", "}
          {agent.archived ? (
            <span className={styles.archived} data-archived-agent="">
              {agent.name} <span className="sr-only">(archived)</span>
            </span>
          ) : (
            agent.name
          )}
        </Fragment>
      ))}
    </span>
  );
}
