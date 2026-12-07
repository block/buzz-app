import { workflowLabel } from "../../features/relay/workflow-attribution";
import { useChannelActivitySubscription } from "../../features/agents/use-channel-agent-activity";
import { useIsPresent } from "motion/react";
import { LightningIcon } from "../../shared/design-system/icons";
import { useChannelIdentityNames } from "../../features/identity-names/react";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { EnvelopeOpenIcon } from "../../shared/design-system/icons";
import {
  createPopoverHandle,
  PopoverPopup,
  PopoverRoot,
  PopoverTrigger,
  type PopoverHandle,
} from "../../shared/design-system/ui/Popover";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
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

type ChannelActivityPopoverProps = {
  session: RelaySession;
  channelId: string;
  channelName: string;
  trigger: ReactElement;
  agents?: readonly string[] | undefined;
  agentProfiles?: ReadonlyMap<string, Profile> | undefined;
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
};

type ActivityPayload = Omit<ChannelActivityPopoverProps, "trigger"> & {
  activeAgents: readonly string[];
  items: readonly ThreadActivityItem[];
  mentions: readonly MentionActivityItem[];
  stale: boolean;
  hasActivity: boolean;
  present: boolean;
};

type ActivityHost = {
  handle: PopoverHandle<ActivityPayload>;
  setPayload(triggerId: string, payload: ActivityPayload): void;
  deletePayload(triggerId: string): void;
  recordPointerType(pointerType: string): void;
  isPreview(triggerId: string): boolean;
  subscribePreview(triggerId: string, listener: () => void): () => void;
  closeIfActive(triggerId: string): void;
  closePreview(): void;
};

const ChannelActivityHostContext = createContext<ActivityHost | null>(null);

function ensureActivityProfiles(payload: ActivityPayload) {
  if (!payload.items.length && !payload.mentions.length) return;
  void payload.session.profiles
    .ensure(
      [
        ...new Set(
          [...payload.mentions, ...payload.items].map(
            ({ authorId, workflowOwnerId }) => workflowOwnerId ?? authorId,
          ),
        ),
      ],
      "background",
    )
    .catch(() => {});
}

/** Shares one Base UI PopoverRoot and PopoverPopup across a sidebar list of
 * detached ChannelActivityPopover triggers so idle rows carry no per-row
 * PopoverRoot/FloatingTree while retaining full Base UI trigger semantics. */
export function ChannelActivityPopoverHost({
  children,
}: {
  children: ReactNode;
}) {
  const [handle] = useState(() => createPopoverHandle<ActivityPayload>());
  const [open, setOpen] = useState(false);
  const [activeTriggerId, setActiveTriggerId] = useState<string | null>(null);
  const [activePayload, setActivePayload] = useState<ActivityPayload | null>(
    null,
  );
  const activeTriggerIdRef = useRef<string | null>(null);
  activeTriggerIdRef.current = activeTriggerId;
  const openRef = useRef(false);
  openRef.current = open;
  const payloads = useRef(new Map<string, ActivityPayload>());
  const triggerPointerType = useRef<string | null>(null);
  const actions =
    useRef<
      NonNullable<ComponentProps<typeof PopoverRoot>["actionsRef"]>["current"]
    >(null);
  const pressedOpen = useRef(false);
  // An opened thread or mention takes focus itself. Base UI returns focus to
  // the trigger in a microtask after closing, which can land after, and steal
  // it from, what opened.
  const handoff = useRef(false);
  const previewId = useRef<string | null>(null);
  const previewListeners = useRef(new Map<string, Set<() => void>>());

  const setPreviewId = useCallback((next: string | null) => {
    const prev = previewId.current;
    if (prev === next) return;
    previewId.current = next;
    if (prev) {
      for (const listener of previewListeners.current.get(prev) ?? [])
        listener();
    }
    if (next) {
      for (const listener of previewListeners.current.get(next) ?? [])
        listener();
    }
  }, []);

  const host = useMemo<ActivityHost>(
    () => ({
      handle,
      setPayload(triggerId, payload) {
        payloads.current.set(triggerId, payload);
      },
      deletePayload(triggerId) {
        payloads.current.delete(triggerId);
      },
      recordPointerType(pointerType) {
        triggerPointerType.current = pointerType;
      },
      isPreview(triggerId) {
        return previewId.current === triggerId;
      },
      subscribePreview(triggerId, listener) {
        let listeners = previewListeners.current.get(triggerId);
        if (!listeners) {
          listeners = new Set();
          previewListeners.current.set(triggerId, listeners);
        }
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) previewListeners.current.delete(triggerId);
        };
      },
      closeIfActive(triggerId) {
        if (!openRef.current || activeTriggerIdRef.current !== triggerId)
          return;
        if (actions.current) actions.current.close();
        else {
          pressedOpen.current = false;
          setPreviewId(null);
          setOpen(false);
        }
      },
      closePreview() {
        if (!openRef.current || pressedOpen.current) return;
        handoff.current = true;
        if (actions.current) actions.current.close();
        else {
          setPreviewId(null);
          setOpen(false);
        }
      },
    }),
    [handle, setPreviewId],
  );

  return (
    <ChannelActivityHostContext value={host}>
      {children}
      <PopoverRoot
        handle={handle}
        modal={false}
        open={open}
        triggerId={activeTriggerId}
        actionsRef={actions}
        onOpenChange={(next, details) => {
          const triggerId = details.trigger?.id ?? activeTriggerIdRef.current;
          const isOtherTrigger =
            !!triggerId && triggerId !== activeTriggerIdRef.current;
          const payload = triggerId
            ? (payloads.current.get(triggerId) ??
              (isOtherTrigger ? undefined : activePayload))
            : activePayload;
          // Hovering a sibling row or a queued hover dismissal must never
          // take over or close an explicit keyboard/touch opening.
          if (details.reason === "trigger-hover" && pressedOpen.current) {
            details.cancel();
            return;
          }
          const mousePress =
            details.reason === "trigger-press" &&
            triggerPointerType.current === "mouse" &&
            details.event instanceof MouseEvent &&
            details.event.detail > 0;
          if (details.reason === "trigger-press")
            triggerPointerType.current = null;
          if (
            next &&
            (!payload?.hasActivity || !payload.present || mousePress)
          ) {
            details.cancel();
            // Clicking another row in the shared host is an outside click for
            // the currently open popover, so dismiss it without stealing focus.
            if (
              openRef.current &&
              isOtherTrigger &&
              details.reason === "trigger-press"
            ) {
              handoff.current = true;
              actions.current?.close();
            }
            return;
          }
          if (!next && mousePress) {
            details.cancel();
            return;
          }
          pressedOpen.current = next && details.reason === "trigger-press";
          setPreviewId(
            next && details.reason === "trigger-hover"
              ? (triggerId ?? null)
              : null,
          );
          setOpen(next);
          if (next) {
            handoff.current = false;
            setActiveTriggerId(triggerId ?? null);
            setActivePayload(payload ?? null);
            if (payload) ensureActivityProfiles(payload);
          }
        }}
        onOpenChangeComplete={(next) => {
          if (!next) {
            setActiveTriggerId(null);
            setActivePayload(null);
          }
        }}
      >
        {({ payload }) => {
          const current =
            (activeTriggerId
              ? payloads.current.get(activeTriggerId)
              : undefined) ??
            payload ??
            activePayload;
          return (
            <PopoverPopup
              data-channel-activity=""
              side="right"
              align="start"
              sideOffset={6}
              size="wide"
              padding="list"
              aria-label={
                current ? `Activity in ${current.channelName}` : "Activity"
              }
              finalFocus={() => !handoff.current}
            >
              {open && current && (
                <ActivityPopupBody
                  key={activeTriggerId ?? current.channelId}
                  payload={current}
                  handoff={handoff}
                  close={() => {
                    if (actions.current) actions.current.close();
                    else setOpen(false);
                  }}
                />
              )}
            </PopoverPopup>
          );
        }}
      </PopoverRoot>
    </ChannelActivityHostContext>
  );
}

export function ChannelActivityPopover(props: ChannelActivityPopoverProps) {
  const host = useContext(ChannelActivityHostContext);
  if (host) return <DetachedChannelActivityTrigger {...props} host={host} />;
  return <StandaloneChannelActivityPopover {...props} />;
}

function useChannelActivityPayload(
  props: Omit<ChannelActivityPopoverProps, "trigger">,
): ActivityPayload {
  const {
    session,
    channelId,
    channelName,
    agents,
    agentProfiles,
    onOpenWorkingAgent,
    onOpenAgentActivity,
    onOpenThread,
    onOpenMention,
  } = props;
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
  const stale = unread > 0 && snapshot.freshness === "stale";
  return useMemo(
    () => ({
      session,
      channelId,
      channelName,
      agents,
      agentProfiles,
      onOpenWorkingAgent,
      onOpenAgentActivity,
      onOpenThread,
      onOpenMention,
      activeAgents,
      items,
      mentions,
      stale,
      hasActivity,
      present,
    }),
    [
      session,
      channelId,
      channelName,
      agents,
      agentProfiles,
      onOpenWorkingAgent,
      onOpenAgentActivity,
      onOpenThread,
      onOpenMention,
      activeAgents,
      items,
      mentions,
      stale,
      hasActivity,
      present,
    ],
  );
}

function DetachedChannelActivityTrigger({
  trigger,
  host,
  ...rest
}: ChannelActivityPopoverProps & { host: ActivityHost }) {
  const generatedId = useId();
  const triggerId =
    (trigger.props as { id?: string | undefined }).id ??
    `base-ui-${generatedId}`;
  const payload = useChannelActivityPayload(rest);
  const latestPayload = useRef(payload);
  latestPayload.current = payload;
  // Register and clean up in useLayoutEffect so StrictMode's simulated
  // cleanup-and-remount restores the payload without requiring a re-render.
  useLayoutEffect(() => {
    host.setPayload(triggerId, latestPayload.current);
    return () => {
      host.closeIfActive(triggerId);
      host.deletePayload(triggerId);
    };
  }, [host, triggerId]);
  useLayoutEffect(() => {
    host.setPayload(triggerId, payload);
  }, [host, triggerId, payload]);
  // Row exit or clearing all activity closes through Base UI so its hover and
  // press state resets cleanly and re-entry cannot resurrect the old popup.
  useLayoutEffect(() => {
    if (!payload.present || !payload.hasActivity) host.closeIfActive(triggerId);
  }, [host, triggerId, payload.present, payload.hasActivity]);
  const subscribePreview = useCallback(
    (listener: () => void) => host.subscribePreview(triggerId, listener),
    [host, triggerId],
  );
  const getPreview = useCallback(
    () => host.isPreview(triggerId),
    [host, triggerId],
  );
  const preview = useSyncExternalStore(
    subscribePreview,
    getPreview,
    getPreview,
  );
  return (
    <PopoverTrigger
      handle={host.handle}
      id={triggerId}
      payload={payload}
      render={trigger}
      data-popup-preview={preview ? "" : undefined}
      openOnHover={payload.hasActivity && payload.present && "preview"}
      onPointerEnter={(event) => {
        // Quiet triggers stay registered on the shared handle so Base UI skips
        // hover-leave dismissal when moving onto them; close any hover preview.
        if (
          event.pointerType !== "touch" &&
          (!payload.hasActivity || !payload.present)
        )
          host.closePreview();
      }}
      onPointerDown={(event) => {
        host.recordPointerType(event.pointerType);
      }}
    />
  );
}

function StandaloneChannelActivityPopover({
  trigger,
  ...rest
}: ChannelActivityPopoverProps) {
  const payload = useChannelActivityPayload(rest);
  const [open, setOpen] = useState(false);
  // Re-entry during the row's exit must not resurrect its old popup.
  if (!payload.present && open) setOpen(false);
  const triggerPointerType = useRef<string | null>(null);
  const actions =
    useRef<
      NonNullable<ComponentProps<typeof PopoverRoot>["actionsRef"]>["current"]
    >(null);
  const pressedOpen = useRef(false);
  const handoff = useRef(false);
  const [preview, setPreview] = useState(false);
  useEffect(() => {
    if (!payload.hasActivity && open) actions.current?.close();
  }, [payload.hasActivity, open]);
  const close = () => {
    if (actions.current) actions.current.close();
    else setOpen(false);
  };
  return (
    <PopoverRoot
      modal={false}
      open={open && payload.present}
      actionsRef={actions}
      onOpenChange={(next, details) => {
        if (next && !payload.hasActivity) return details.cancel();
        if (details.reason === "trigger-press") {
          const mousePress =
            triggerPointerType.current === "mouse" &&
            details.event instanceof MouseEvent &&
            details.event.detail > 0;
          triggerPointerType.current = null;
          if (mousePress) {
            details.cancel();
            return;
          }
        }
        // A queued hover dismissal must not close a newer keyboard/touch opening.
        if (
          !next &&
          details.reason === "trigger-hover" &&
          pressedOpen.current
        ) {
          details.cancel();
          return;
        }
        pressedOpen.current = next && details.reason === "trigger-press";
        setPreview(next && details.reason === "trigger-hover");
        setOpen(next);
        if (next) {
          handoff.current = false;
          ensureActivityProfiles(payload);
        }
      }}
    >
      <PopoverTrigger
        render={trigger}
        data-popup-preview={preview ? "" : undefined}
        openOnHover={payload.hasActivity && "preview"}
        onPointerDown={(event) => {
          triggerPointerType.current = event.pointerType;
        }}
      />
      <PopoverPopup
        data-channel-activity=""
        side="right"
        align="start"
        sideOffset={6}
        size="wide"
        padding="list"
        aria-label={`Activity in ${payload.channelName}`}
        finalFocus={() => !handoff.current}
      >
        {open && (
          <ActivityPopupBody
            payload={payload}
            handoff={handoff}
            close={close}
          />
        )}
      </PopoverPopup>
    </PopoverRoot>
  );
}

function ActivityPopupBody({
  payload,
  handoff,
  close,
}: {
  payload: ActivityPayload;
  handoff: { current: boolean };
  close(): void;
}) {
  const {
    session,
    channelId,
    channelName,
    activeAgents,
    agentProfiles,
    items,
    mentions,
    stale,
    onOpenWorkingAgent,
    onOpenAgentActivity,
    onOpenThread,
    onOpenMention,
  } = payload;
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
  return (
    <div className={activityStyles.activityList}>
      {stale && <p className={styles.activityStale}>May be out of date</p>}
      {activeAgents.length > 0 && (
        <section aria-label="Agents working now">
          <h2 className={activityStyles.activitySectionLabel}>Working now</h2>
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
          <h2 className={activityStyles.activitySectionLabel}>Mentions</h2>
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
  );
}
