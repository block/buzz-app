import {
  Component,
  memo,
  type ReactNode,
  useCallback,
  useInsertionEffect,
  useMemo,
  useRef,
} from "react";
import type { Attachment } from "../relay/contracts";
import type { PanelProps, RegisteredPanel } from "./service";

type ViewProps = PanelProps & {
  panel: RegisteredPanel;
  /** Host-owned identity when several addresses inspect the same content. */
  contentKey?: string | undefined;
};

// Pages own placement and closing; this boundary contains a plugin's render errors.
// Hosts rebuild `close` and event handlers on every render, as when tabs change.
// The panel gets stable stand-ins for event callbacks while passing `canOpen`
// directly (since panels read it during render), so a panel re-renders for its
// own state or a real change of target, panel availability, or context.
export function PanelView({
  panel,
  contentKey,
  target,
  close,
  context,
  channelContext,
}: ViewProps) {
  const latest = useRef({ close, context });
  useInsertionEffect(() => {
    latest.current = { close, context };
  });
  const stableClose = useCallback(() => latest.current.close(), []);
  const channelId = context?.channelId;
  const rootId = context?.rootId;
  const canOpen = context?.canOpen;
  const push = !!context?.push;
  const openMedia = !!context?.openMedia;
  const stableContext = useMemo(
    () =>
      channelId === undefined || !canOpen
        ? undefined
        : {
            channelId,
            ...(rootId !== undefined && { rootId }),
            canOpen,
            open: (next: string) => latest.current.context?.open(next) ?? false,
            ...(push && {
              push: (next: string) =>
                latest.current.context?.push?.(next) ?? false,
            }),
            ...(openMedia && {
              openMedia: (messageId: string, attachment: Attachment) =>
                latest.current.context?.openMedia?.(messageId, attachment) ??
                false,
            }),
          },
    [channelId, rootId, canOpen, push, openMedia],
  );
  // Compared by value: hosts may build this object inline.
  const scope = channelContext?.scope;
  const channel = channelContext?.channelId;
  const channelName = channelContext?.channelName;
  const viewer = channelContext?.viewer;
  const relayUrl = channelContext?.relayUrl;
  const threadId = channelContext?.threadId;
  const stableChannel = useMemo(
    () =>
      scope === undefined ||
      channel === undefined ||
      channelName === undefined ||
      viewer === undefined ||
      relayUrl === undefined
        ? undefined
        : {
            scope,
            channelId: channel,
            channelName,
            viewer,
            relayUrl,
            ...(threadId !== undefined && { threadId }),
          },
    [scope, channel, channelName, viewer, relayUrl, threadId],
  );
  return (
    <PanelContent
      panel={panel}
      contentKey={contentKey}
      target={target}
      close={stableClose}
      context={stableContext}
      channelContext={stableChannel}
    />
  );
}

const PanelContent = memo(function PanelContent({
  panel,
  contentKey,
  ...props
}: ViewProps) {
  const Content = panel.component;
  return (
    <PanelBoundary
      key={`${panel.key}:${panel.revision}:${contentKey ?? props.target}`}
    >
      <Content {...props} />
    </PanelBoundary>
  );
});

class PanelBoundary extends Component<
  { children: ReactNode },
  { error: string | null }
> {
  state: { error: string | null } = { error: null };
  static getDerivedStateFromError(error: unknown) {
    return { error: String(error) };
  }
  render() {
    return this.state.error ? (
      <div role="alert" className="notice">
        <h3>This panel couldn’t open</h3>
        <p>{this.state.error}</p>
      </div>
    ) : (
      this.props.children
    );
  }
}
