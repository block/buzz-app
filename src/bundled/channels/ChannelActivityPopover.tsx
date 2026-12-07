import { workflowLabel } from "../../features/relay/workflow-attribution";
import { useChannelActivitySubscription } from "../../features/agents/use-channel-agent-activity";
import { useIsPresent } from "motion/react";
import { LightningIcon } from "../../shared/design-system/icons";
import { useChannelIdentityNames } from "../../features/identity-names/react";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { EnvelopeOpenIcon } from "../../shared/design-system/icons";
import {
  PopoverRoot,
  PopoverPopup,
} from "../../shared/design-system/ui/Popover";
import { hoverOpenTiming } from "../../shared/design-system/ui/hoverIntent";
import {
  cloneElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ComponentProps,
  type Ref,
} from "react";
import { selectProfiles } from "../../features/relay/profile-selection";
import type { Profile } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import type {
  MentionActivityItem,
  ThreadActivityItem,
} from "../../features/relay/unread";
import { Avatar } from "../../shared/Avatar";
import { Avatar as WorkflowAvatar } from "../../shared/design-system/ui/Avatar";
import { publicKeyLabels } from "../../shared/identity/public-key";
import styles from "./Channels.module.css";
import activityStyles from "../../features/agents/ActivityRows.module.css";
import { AgentActivityRow } from "../../features/agents/AgentActivityRow";
import { workingAgentDetails } from "./working-agents";
import { avatarMedia } from "../../shared/avatar-source";
import { incompletePreview } from "../inbox/InboxRow";
import { shortRelativeTimestamp } from "../../shared/relative-timestamp";

const workingDuration = (startedAt: number, now: number) => {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${seconds % 60}s`;
};
const noSubscribe = () => () => {};

function ActivityRow({
  item,
  noun,
  previewId,
  session,
  agents,
  onOpen,
  read,
}: {
  item: ThreadActivityItem | MentionActivityItem;
  noun: "thread" | "mention";
  /** A message whose body Activity must not show until its edits and
   * deletions are checked. */
  previewId?: string;
  session: RelaySession;
  agents: readonly string[];
  onOpen(): void;
  read(): Promise<unknown>;
}) {
  const selection = useMemo(
    () =>
      selectProfiles(session.profiles, [item.workflowOwnerId ?? item.authorId]),
    [session.profiles, item.authorId, item.workflowOwnerId],
  );
  const profiles = useSyncExternalStore(
    selection.subscribe,
    selection.snapshot,
    selection.snapshot,
  );
  const displayId = item.workflowOwnerId ?? item.authorId;
  const profile = profiles.get(displayId);
  const resolveName = useChannelIdentityNames(session, item.channelId);
  const resolved = resolveName(
    displayId,
    profile?.name ?? displayId.slice(0, 10),
  );
  const name = item.workflowOwnerId ? workflowLabel(resolved) : resolved;
  const feed = useSyncExternalStore(
    session.inboxFeed.subscribe,
    session.inboxFeed.snapshot,
    session.inboxFeed.snapshot,
  );
  const preview = incompletePreview(feed, [previewId]) ?? item.preview;
  const isAgent =
    agents.includes(item.authorId) ||
    !!profile?.isAgent ||
    session.agentChoices
      .snapshot()
      .identities.some(({ pubkey }) => pubkey === item.authorId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const markRead = async () => {
    if (pending) return;
    setPending(true);
    setError(false);
    try {
      await read();
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  };
  // The error sits outside the row, so Mark as read stays centered on the dot.
  return (
    <>
      <div
        className={`${activityStyles.activityItem} ${activityStyles.activityItemUnread}`}
      >
        <NavigationItem
          type="button"
          aria-label={`Open unread ${noun} from ${name}: ${preview}`}
          onClick={onOpen}
          icon={
            item.workflowOwnerId ? (
              <WorkflowAvatar
                alt="Workflow"
                fallback="Workflow"
                fallbackContent={<LightningIcon size={20} />}
                shape="squircle"
              />
            ) : (
              <Avatar
                name={name}
                src={avatarMedia(profile?.picture, session.media)}
                shape={isAgent ? "squircle" : "circle"}
                className={activityStyles.activityAvatar ?? ""}
              />
            )
          }
          label={
            <span className={activityStyles.activityItemBody}>
              <span className={activityStyles.activityItemHeading}>
                <strong>{name}</strong>
                <span className={activityStyles.activityTimestamp}>
                  {shortRelativeTimestamp(item.createdAt)}
                </span>
              </span>
              <span className={styles.activityItemPreview}>{preview}</span>
            </span>
          }
          trailing={
            <span
              className={activityStyles.activityUnreadDot}
              aria-hidden="true"
              data-activity-unread=""
            />
          }
        />
        <span className={activityStyles.activityItemAction}>
          <IconButton
            size="toolbar"
            icon={<EnvelopeOpenIcon />}
            aria-label={`Mark ${noun} from ${name} as read`}
            title="Mark as read"
            loading={pending}
            onClick={() => void markRead()}
          />
        </span>
      </div>
      {error && (
        <p className={styles.activityReadError} role="alert">
          Could not mark this {noun} as read. Try again.
        </p>
      )}
    </>
  );
}

type TriggerProps = {
  ref?: Ref<HTMLElement>;
  onPointerEnter?: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerLeave?: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  onClick?: (event: ReactMouseEvent<HTMLElement>) => void;
  "data-popup-open"?: string | undefined;
  "data-popup-preview"?: string | undefined;
  "aria-expanded"?: boolean | undefined;
  "aria-haspopup"?: "dialog" | undefined;
};

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") ref(value);
  else if (ref && "current" in ref)
    (ref as { current: T | null }).current = value;
}

/** Whether `(px, py)` lies inside the popup or the safe corridor triangle from
 * the trigger exit point `(ox, oy)` to the popup's nearest vertical edge. */
function inHoverCorridor(
  px: number,
  py: number,
  ox: number,
  oy: number,
  rect: DOMRect,
) {
  if (
    px >= rect.left &&
    px <= rect.right &&
    py >= rect.top &&
    py <= rect.bottom
  )
    return true;
  const edgeX =
    ox <= rect.left ? rect.left : ox >= rect.right ? rect.right : ox;
  const topY = rect.top - 4;
  const bottomY = rect.bottom + 4;
  const cross = (ax: number, ay: number, bx: number, by: number) =>
    (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d1 = cross(ox, oy, edgeX, topY);
  const d2 = cross(edgeX, topY, edgeX, bottomY);
  const d3 = cross(edgeX, bottomY, ox, oy);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

export function ChannelActivityPopover({
  session,
  channelId,
  channelName,
  trigger,
  agents,
  agentProfiles,
  onOpenWorkingAgent,
  onOpenAgentActivity,
  onOpenThread,
  onOpenMention,
}: {
  session: RelaySession;
  channelId: string;
  channelName: string;
  trigger: ReactElement;
  agents?: readonly string[];
  agentProfiles?: ReadonlyMap<string, Profile>;
  onOpenWorkingAgent?: (
    channelId: string,
    agent: string,
    messageId: string | undefined,
  ) => void;
  onOpenAgentActivity?: (
    channelId: string,
    agent: string,
    messageId: string | undefined,
  ) => void;
  onOpenThread(item: ThreadActivityItem): void;
  onOpenMention(item: MentionActivityItem): void;
}) {
  const present = useIsPresent();
  const subscribe = useCallback(
    (listener: () => void) =>
      session.unread.subscribeActivity(channelId, listener),
    [session, channelId],
  );
  const get = useCallback(
    () => session.unread.activity(channelId),
    [session, channelId],
  );
  const snapshot = useSyncExternalStore(subscribe, get, get);
  const items = snapshot.items ?? [];
  const mentions = snapshot.mentions ?? [];
  const activeAgents = agents ?? [];
  const unread = items.length + mentions.length;
  const hasActivity = unread > 0 || activeAgents.length > 0;
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  // Re-entry during the row's exit must not resurrect its old popup.
  if (!present && open) {
    setOpen(false);
    setPreview(false);
  }
  const triggerEl = useRef<HTMLElement | null>(null);
  const popupEl = useRef<HTMLDivElement | null>(null);
  const triggerPointerType = useRef<string | null>(null);
  const pressedOpen = useRef(false);
  const handoff = useRef(false);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const stopCorridor = useRef<(() => void) | undefined>(undefined);
  const hoveringPopup = useRef(false);

  const clearTimers = useCallback(() => {
    if (openTimer.current !== undefined) {
      clearTimeout(openTimer.current);
      openTimer.current = undefined;
    }
    if (closeTimer.current !== undefined) {
      clearTimeout(closeTimer.current);
      closeTimer.current = undefined;
    }
    stopCorridor.current?.();
    stopCorridor.current = undefined;
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const ensureProfiles = useCallback(() => {
    if (!unread) return;
    void session.profiles
      .ensure(
        [
          ...new Set(
            [...mentions, ...items].map(
              ({ authorId, workflowOwnerId }) => workflowOwnerId ?? authorId,
            ),
          ),
        ],
        "background",
      )
      .catch(() => {});
  }, [session, unread, mentions, items]);

  const openNow = useCallback(
    (asPreview: boolean) => {
      if (!hasActivity || !present) return;
      clearTimers();
      handoff.current = false;
      pressedOpen.current = !asPreview;
      setPreview(asPreview);
      setOpen(true);
      ensureProfiles();
    },
    [hasActivity, present, clearTimers, ensureProfiles],
  );

  const closeNow = useCallback(() => {
    clearTimers();
    pressedOpen.current = false;
    hoveringPopup.current = false;
    setPreview(false);
    setOpen(false);
  }, [clearTimers]);

  useEffect(() => {
    if (!hasActivity && open) closeNow();
  }, [hasActivity, open, closeNow]);

  const scheduleHoverClose = useCallback(() => {
    if (pressedOpen.current) return;
    if (closeTimer.current !== undefined) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      closeTimer.current = undefined;
      if (!hoveringPopup.current && !pressedOpen.current) {
        setPreview(false);
        setOpen(false);
      }
    }, hoverOpenTiming.preview.closeDelay);
  }, []);

  const trackCorridorOrClose = useCallback(
    (originX: number, originY: number) => {
      stopCorridor.current?.();
      stopCorridor.current = undefined;
      const popup = popupEl.current;
      const rect = popup?.getBoundingClientRect();
      if (!popup || !rect || rect.width === 0 || rect.height === 0) {
        scheduleHoverClose();
        return;
      }
      const doc = popup.ownerDocument;
      const idle = setTimeout(() => {
        stop();
        scheduleHoverClose();
      }, 350);
      const onMove = (move: PointerEvent) => {
        if (hoveringPopup.current || pressedOpen.current) {
          stop();
          return;
        }
        const liveRect = popupEl.current?.getBoundingClientRect();
        if (
          !liveRect ||
          !inHoverCorridor(
            move.clientX,
            move.clientY,
            originX,
            originY,
            liveRect,
          )
        ) {
          stop();
          scheduleHoverClose();
        }
      };
      const stop = () => {
        clearTimeout(idle);
        doc.removeEventListener("pointermove", onMove, true);
        if (stopCorridor.current === stop) stopCorridor.current = undefined;
      };
      stopCorridor.current = stop;
      doc.addEventListener("pointermove", onMove, true);
    },
    [scheduleHoverClose],
  );

  const triggerProps = trigger.props as TriggerProps;
  const origRef = triggerProps.ref;
  const attachTrigger = useCallback(
    (node: HTMLElement | null) => {
      triggerEl.current = node;
      assignRef(origRef, node);
    },
    [origRef],
  );

  const shown = open && present && hasActivity;
  const [popupPresent, setPopupPresent] = useState(false);
  if (shown && !popupPresent) setPopupPresent(true);

  const clonedTrigger = cloneElement(trigger as ReactElement<TriggerProps>, {
    ref: attachTrigger,
    "data-popup-open": shown ? "" : undefined,
    "data-popup-preview": shown && preview ? "" : undefined,
    "aria-expanded": shown,
    "aria-haspopup": "dialog",
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      triggerPointerType.current = event.pointerType;
      triggerProps.onPointerDown?.(event);
    },
    onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
      triggerProps.onPointerEnter?.(event);
      if (event.pointerType === "touch") return;
      stopCorridor.current?.();
      stopCorridor.current = undefined;
      if (closeTimer.current !== undefined) {
        clearTimeout(closeTimer.current);
        closeTimer.current = undefined;
      }
      if (!hasActivity || !present || open) return;
      if (openTimer.current !== undefined) clearTimeout(openTimer.current);
      openTimer.current = setTimeout(() => {
        openTimer.current = undefined;
        openNow(true);
      }, hoverOpenTiming.preview.delay);
    },
    onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => {
      triggerProps.onPointerLeave?.(event);
      if (openTimer.current !== undefined) {
        clearTimeout(openTimer.current);
        openTimer.current = undefined;
      }
      if (open && preview) trackCorridorOrClose(event.clientX, event.clientY);
    },
    onClick: (event: ReactMouseEvent<HTMLElement>) => {
      triggerProps.onClick?.(event);
      const pointerType = triggerPointerType.current;
      triggerPointerType.current = null;
      const mousePress =
        (pointerType === "mouse" || pointerType === null) && event.detail > 0;
      if (mousePress) return;
      if (!hasActivity || !present) return;
      if (open && !preview) closeNow();
      else openNow(false);
    },
  });

  return (
    <>
      {clonedTrigger}
      {popupPresent && (
        <OpenChannelActivityPopup
          open={shown}
          session={session}
          channelId={channelId}
          channelName={channelName}
          anchor={triggerEl}
          popupRef={popupEl}
          activeAgents={activeAgents}
          agentProfiles={agentProfiles}
          items={items}
          mentions={mentions}
          stale={unread > 0 && snapshot.freshness === "stale"}
          handoff={handoff}
          preview={preview}
          onClose={closeNow}
          onExited={() => setPopupPresent(false)}
          onPopupEnter={() => {
            hoveringPopup.current = true;
            stopCorridor.current?.();
            stopCorridor.current = undefined;
            if (closeTimer.current !== undefined) {
              clearTimeout(closeTimer.current);
              closeTimer.current = undefined;
            }
          }}
          onPopupLeave={() => {
            hoveringPopup.current = false;
            if (preview) scheduleHoverClose();
          }}
          onOpenWorkingAgent={onOpenWorkingAgent}
          onOpenAgentActivity={onOpenAgentActivity}
          onOpenThread={onOpenThread}
          onOpenMention={onOpenMention}
        />
      )}
    </>
  );
}

function OpenChannelActivityPopup({
  open,
  session,
  channelId,
  channelName,
  anchor,
  popupRef,
  activeAgents,
  agentProfiles,
  items,
  mentions,
  stale,
  handoff,
  preview,
  onClose,
  onExited,
  onPopupEnter,
  onPopupLeave,
  onOpenWorkingAgent,
  onOpenAgentActivity,
  onOpenThread,
  onOpenMention,
}: {
  open: boolean;
  session: RelaySession;
  channelId: string;
  channelName: string;
  anchor: { current: HTMLElement | null };
  popupRef: { current: HTMLDivElement | null };
  activeAgents: readonly string[];
  agentProfiles?: ReadonlyMap<string, Profile> | undefined;
  items: readonly ThreadActivityItem[];
  mentions: readonly MentionActivityItem[];
  stale: boolean;
  handoff: { current: boolean };
  preview: boolean;
  onClose(): void;
  onExited(): void;
  onPopupEnter(): void;
  onPopupLeave(): void;
  onOpenWorkingAgent?:
    | ((
        channelId: string,
        agent: string,
        messageId: string | undefined,
      ) => void)
    | undefined;
  onOpenAgentActivity?:
    | ((
        channelId: string,
        agent: string,
        messageId: string | undefined,
      ) => void)
    | undefined;
  onOpenThread(item: ThreadActivityItem): void;
  onOpenMention(item: MentionActivityItem): void;
}) {
  // Start closed on the mount render and open in layout before first paint so
  // Base UI runs its [data-starting-style] entry transition.
  const [entered, setEntered] = useState(false);
  useLayoutEffect(() => {
    setEntered(true);
  }, []);
  const agentIds = activeAgents.join(",");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!activeAgents.length) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeAgents.length]);
  const subscribeWork = useChannelActivitySubscription(
    session.agentActivity,
    channelId,
  );
  const getTargets = useCallback(() => {
    if (!agentIds) return "[]";
    const activity = session.agentActivity.snapshot(channelId);
    return JSON.stringify(
      agentIds
        .split(",")
        .map(
          (agent) => workingAgentDetails(activity, channelId, agent) ?? null,
        ),
    );
  }, [session, channelId, agentIds]);
  const details = JSON.parse(
    useSyncExternalStore(
      activeAgents.length ? subscribeWork : noSubscribe,
      getTargets,
      getTargets,
    ),
  ) as ({
    startedAt: number;
    messageId?: string;
    label?: string;
  } | null)[];
  const keyLabels = publicKeyLabels(activeAgents);
  const actions =
    useRef<
      NonNullable<ComponentProps<typeof PopoverRoot>["actionsRef"]>["current"]
    >(null);
  const close = () => {
    if (actions.current) actions.current.close();
    else onClose();
  };
  return (
    <PopoverRoot
      modal={false}
      open={open && entered}
      actionsRef={actions}
      onOpenChangeComplete={(next) => {
        if (!next) onExited();
      }}
      onOpenChange={(next, openDetails) => {
        if (!next) {
          if (
            openDetails.reason === "outside-press" &&
            openDetails.event?.target instanceof Node &&
            anchor.current?.contains(openDetails.event.target)
          ) {
            openDetails.cancel();
            return;
          }
          onClose();
        }
      }}
    >
      <PopoverPopup
        ref={popupRef}
        anchor={anchor}
        data-channel-activity=""
        side="right"
        align="start"
        sideOffset={6}
        size="wide"
        padding="list"
        aria-label={`Activity in ${channelName}`}
        initialFocus={preview ? false : undefined}
        finalFocus={
          preview
            ? false
            : () =>
                !handoff.current && anchor.current ? anchor.current : false
        }
        onPointerEnter={onPopupEnter}
        onPointerLeave={onPopupLeave}
      >
        {open && entered && (
          <div className={activityStyles.activityList}>
            {stale && (
              <p className={styles.activityStale}>May be out of date</p>
            )}
            {activeAgents.length > 0 && (
              <section aria-label="Agents working now">
                <h2 className={activityStyles.activitySectionLabel}>
                  Working now
                </h2>
                {activeAgents.map((agent, index) => {
                  const profile = agentProfiles?.get(agent);
                  const name = profile?.name ?? keyLabels.get(agent) ?? "Agent";
                  const { messageId, startedAt, label } = details[index] ?? {};
                  return (
                    <AgentActivityRow
                      key={agent}
                      name={name}
                      picture={avatarMedia(profile?.picture, session.media)}
                      status={label ?? "Working"}
                      meta={
                        startedAt === undefined
                          ? "—"
                          : workingDuration(startedAt, now)
                      }
                      openLabel={`Open ${messageId ? "thread" : "conversation"} for ${name} in ${channelName}`}
                      onOpen={() => {
                        close();
                        onOpenWorkingAgent?.(channelId, agent, messageId);
                      }}
                      onOpenActivity={
                        onOpenAgentActivity
                          ? () => {
                              close();
                              onOpenAgentActivity(channelId, agent, messageId);
                            }
                          : undefined
                      }
                    />
                  );
                })}
              </section>
            )}
            {mentions.length > 0 && (
              <section aria-label="Mentions">
                <h2 className={activityStyles.activitySectionLabel}>
                  Mentions
                </h2>
                {mentions.map((mention) => (
                  <ActivityRow
                    key={mention.messageId}
                    item={mention}
                    noun="mention"
                    previewId={mention.messageId}
                    session={session}
                    agents={activeAgents}
                    onOpen={() => {
                      handoff.current = true;
                      close();
                      onOpenMention(mention);
                    }}
                    read={() =>
                      session.unread.markThrough(
                        {
                          kind: "message",
                          channelId: mention.channelId,
                          messageId: mention.messageId,
                        },
                        mention.messageId,
                      )
                    }
                  />
                ))}
              </section>
            )}
            {items.length > 0 && (
              <section aria-label="Unread threads">
                <h2 className={activityStyles.activitySectionLabel}>
                  Unread threads
                </h2>
                {items.map((item) => (
                  <ActivityRow
                    key={item.rootId}
                    item={item}
                    noun="thread"
                    session={session}
                    agents={activeAgents}
                    onOpen={() => {
                      handoff.current = true;
                      close();
                      onOpenThread(item);
                    }}
                    read={() =>
                      session.unread.markThrough(
                        {
                          kind: "thread",
                          channelId: item.channelId,
                          rootId: item.rootId,
                        },
                        item.latestMessageId,
                      )
                    }
                  />
                ))}
              </section>
            )}
          </div>
        )}
      </PopoverPopup>
    </PopoverRoot>
  );
}
