import { createContext, useRef, useSyncExternalStore } from "react";
import { isHostOnlyContribution } from "../../plugins/provenance";
import type { ChannelMessage } from "../relay/contracts";
import { useComposerScope } from "../messages/composer-overlay";
import type { ConversationExtensions } from "./contracts";
import styles from "../messages/Messages.module.css";
import { MessageCard } from "./MessageBody";

// Only the host card reads this. Chat keeps the outcome in the message,
// while the workspace moves focus to a surviving control.
export const WorkspaceRequestFocus = createContext<
  (() => HTMLElement | null) | null
>(null);

export function WorkspacePluginRequests({
  registry,
  rows,
}: {
  registry: NonNullable<ConversationExtensions["messages"]>;
  rows: readonly ChannelMessage[];
}) {
  const entries = useSyncExternalStore(registry.subscribe, registry.snapshot);
  const renderer = entries.find(
    (entry) => entry.id === "plugin-request" && isHostOnlyContribution(entry),
  );
  const strip = useRef<HTMLDivElement>(null);
  const composer = useComposerScope()?.handle;
  if (!renderer) return null;

  // The card checks the author against this device's request. A repeated
  // tag from another author must never displace the real request.
  const messages = new Map<string, ChannelMessage>();
  for (const row of rows) {
    if (row.pluginRequest)
      messages.set(`${row.pluginRequest.id}:${row.authorId}`, row);
  }
  if (!messages.size) return null;

  const survivor = () =>
    strip.current?.querySelector<HTMLElement>("button:enabled") ??
    composer?.dock()?.querySelector<HTMLElement>("[data-composer-input]") ??
    strip.current?.closest<HTMLElement>(
      "[data-attachment-drop-zone][tabindex]",
    ) ??
    null;
  return (
    <WorkspaceRequestFocus.Provider value={survivor}>
      <div ref={strip} className={styles.workspaceRequests}>
        {Array.from(messages, ([key, message]) => (
          <MessageCard
            key={key}
            registry={registry}
            renderer={renderer}
            message={message}
          >
            {null}
          </MessageCard>
        ))}
      </div>
    </WorkspaceRequestFocus.Provider>
  );
}
