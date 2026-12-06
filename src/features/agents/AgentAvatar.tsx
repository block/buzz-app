import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { ThinkingBadge } from "../../shared/design-system/ui/agent-thinking/ThinkingBadge";
import type { RelaySession } from "../relay/session";
import { useChannelActivitySubscription } from "./use-channel-agent-activity";
import "./agent-avatar.css";

type AgentAvatarProps = ComponentProps<typeof Avatar> & {
  session?: RelaySession | undefined;
  agentPubkey?: string | undefined;
  channelId?: string | undefined;
  working?: boolean | undefined;
  thinkingDescriptionId?: string | undefined;
};
export function AgentAvatar(props: AgentAvatarProps) {
  if (props.shape === "squircle") return <ActiveAgentAvatar {...props} />;
  return <Avatar {...props} />;
}
const noSubscribe = () => () => {};
/**
 * Widths avatars last reported, which change with the text size: by fixed
 * size, and for an avatar that fills its box, by that box's class.
 */
const reportedWidths = new Map<string, number>();
const widthKey = (size: string, node: HTMLElement) =>
  size === "fill" ? `fill ${node.parentElement?.className ?? ""}` : size;
function ActiveAgentAvatar({
  session,
  agentPubkey,
  channelId,
  working,
  thinkingDescriptionId,
  ...props
}: AgentAvatarProps) {
  const activity = working === undefined ? session?.agentActivity : undefined;
  const subscribe = useChannelActivitySubscription(
    activity,
    channelId || undefined,
  );
  const getThinking = () => {
    const snapshot = activity?.snapshot(channelId || undefined);
    return (
      working ??
      !!(
        agentPubkey &&
        (snapshot?.turns.some(
          (turn) =>
            turn.agent === agentPubkey &&
            turn.state === "working" &&
            (!channelId || turn.channelId === channelId),
        ) ||
          snapshot?.typing.some(
            (entry) =>
              entry.agent === agentPubkey &&
              (!channelId || entry.channelId === channelId),
          ))
      )
    );
  };
  const thinking = useSyncExternalStore(
    channelId ? subscribe : (activity?.subscribe ?? noSubscribe),
    getThinking,
    getThinking,
  );
  const visible = thinking || props.statusBadge === "online";
  const root = useRef<HTMLSpanElement>(null);
  const sized = props.size ?? "default";
  const [size, setSize] = useState(() => reportedWidths.get(sized) ?? 40);
  const mountedWidth = useEffectEvent((key: string, node: HTMLElement) => {
    // Avatars of one size share a width, so one avatar measured or reported
    // sizes the next without laying it out.
    const known = reportedWidths.get(key);
    // A hidden badge draws nothing at any size: it takes what is known and
    // waits for the observer's report, after the engine's own layout. A shown
    // one needs its size before it paints; one filling a box reads its own,
    // as boxes of one class can differ.
    if (!visible || (known !== undefined && sized !== "fill")) return known;
    const width = node.getBoundingClientRect().width;
    if (width > 0) reportedWidths.set(key, width);
    return width;
  });
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const key = widthKey(sized, node);
    const width = mountedWidth(key, node);
    if (width !== undefined) setSize(width);
    const observer = new ResizeObserver((entries) => {
      const width = entries.at(-1)?.borderBoxSize?.[0]?.inlineSize;
      if (width === undefined) {
        setSize(node.getBoundingClientRect().width);
        return;
      }
      // A hidden avatar reports no width.
      if (width > 0) reportedWidths.set(key, width);
      setSize(width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [sized]);
  return (
    <>
      <span
        ref={root}
        className="agent-motion-avatar"
        data-size={sized}
        role="img"
        aria-label={
          props.alt
            ? `${props.alt}${thinking ? ", thinking" : props.statusBadge === "online" ? ", available" : props.statusBadge ? `, ${props.statusBadge}` : ""}`
            : undefined
        }
        aria-hidden={!props.alt || undefined}
      >
        <ThinkingBadge avatarSize={size} thinking={thinking} enabled={visible}>
          <Avatar
            {...props}
            alt=""
            size="fill"
            statusBadge={visible ? undefined : props.statusBadge}
          />
        </ThinkingBadge>
      </span>
      {thinkingDescriptionId && (
        <span className="sr-only" id={thinkingDescriptionId}>
          {thinking ? "Agent is thinking" : ""}
        </span>
      )}
    </>
  );
}
