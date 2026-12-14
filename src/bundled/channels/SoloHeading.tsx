import type { Conversation } from "../../features/conversation/service";
import { prepareSoloMove } from "../../features/channel-navigation/solo-navigation";
import { useSoloNavigation } from "../../features/channel-navigation/solo-navigation-react";
import { soloNavigationFor } from "../../features/channel-navigation/solo-navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { SoloTitle } from "../../features/solo/SoloPresentation";
import { PanelHeader } from "../../shared/design-system/ui/PanelHeader";
import identityStyles from "./ChannelHeaderIdentity.module.css";
import { WorkspaceSettings } from "../../features/solo/WorkspaceSettings";
import type { ChannelLifecycleAction } from "../../features/relay/channel-lifecycle-protocol";
import type { ChannelSummary } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import type { Navigation } from "../../features/navigation/controller";
import { Button } from "../../shared/design-system/ui/Button";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import {
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuIcon,
  MenuItem,
  MenuPopup,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from "../../shared/design-system/ui/Menu";
import {
  ArrowSquareOutIcon,
  DotsThreeIcon,
} from "../../shared/design-system/icons";
import {
  ChannelMembersButton,
  ChannelMembersDialog,
} from "./ChannelMembersDialog";
import { SoloChatMenuItems } from "./SoloChatMenu";
import { NewWorkspace } from "../../features/solo/NewWorkspace";
import { ToastNotice } from "../../shared/design-system/ui/Toast";
import { useSoloOwner } from "./ChatSharedMark";

const noSubscription = () => () => {};

type SoloToolbarProps = {
  session: RelaySession;
  chatMenus?: Conversation["chatMenus"] | undefined;
  scope: string;
  channel: ChannelSummary;
  navigator?: Navigation | undefined;
  signal?: AbortSignal | undefined;
  /** Panel launchers, owned by the conversation page. */
  children?: ReactNode;
  /** The tab pane toggle, owned by the conversation page; it ends the header. */
  paneToggle?: ReactNode;
  /** Shows the chat in the main view, from a host that shows it elsewhere. */
  onOpen?: (() => void) | undefined;
  /** Absent where no host can finish a conversion. */
  onConvert?: ((trigger: HTMLElement | null) => void) | undefined;
  onLifecycle(action: ChannelLifecycleAction, trigger?: HTMLElement): void;
  /** Reports a move started here; see `useSoloMoveRecovery`. */
  onMove(move: Promise<unknown>): void;
};

function hasChatActions(channel: ChannelSummary) {
  return (
    !channel.cached && (!channel.readOnly || channel.viewerRole === "guest")
  );
}

/** The header of a conversation shown with the Solo treatment. */
export function SoloHeading(props: SoloToolbarProps) {
  const owner = useSoloOwner(props.session, props.channel);
  return (
    <SoloToolbar
      {...props}
      key={props.channel.archived ? "archived" : "active"}
      renderHeader={(actions, wrapTitle) =>
        props.channel.archived ? (
          <SoloTitle channel={props.channel} wrapTitle={wrapTitle}>
            {actions}
          </SoloTitle>
        ) : (
          <div className={identityStyles.soloHeader}>
            <PanelHeader
              title={wrapTitle(
                <ChannelMembersButton
                  session={props.session}
                  channelId={props.channel.id}
                  conversationName={props.channel.name}
                  owner={owner}
                  navigator={props.navigator}
                  signal={props.signal}
                />,
              )}
              actions={actions}
            />
          </div>
        )
      }
    />
  );
}

/** A Solo chat's header actions, wherever the chat is shown. */
export function SoloToolbar({
  session,
  chatMenus,
  scope,
  channel,
  navigator,
  signal,
  children,
  paneToggle,
  onOpen,
  onConvert,
  onLifecycle,
  onMove,
  renderHeader,
}: SoloToolbarProps & {
  renderHeader?: (
    actions: ReactNode,
    wrapTitle: (title: ReactNode) => ReactNode,
  ) => ReactNode;
}) {
  const menus = useSyncExternalStore(
    chatMenus?.subscribe ?? noSubscription,
    () => chatMenus?.snapshot(),
  );
  const regions = useSoloNavigation(session);
  const region = regions.regions.find(
    (region) =>
      region.reason !== "disabled" &&
      region.channels.some((item) => item.id === channel.id),
  );
  const actionsTrigger = useRef<HTMLButtonElement>(null);
  // Each dialog returns focus to the control that opened it.
  const [settingsOpen, setSettingsOpen] = useState<{
    visit: AbortSignal | undefined;
    trigger: RefObject<HTMLButtonElement | null>;
  }>();
  const [sharing, setSharing] = useState<{ visit: AbortSignal | undefined }>();
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const owner = useSoloOwner(session, channel);
  const [readError, setReadError] = useState<string>();
  const preferences = session.sidebarPreferences;
  const menuItems = (
    <>
      {onOpen && (
        <>
          <MenuItem onClick={onOpen}>
            <MenuIcon>
              <ArrowSquareOutIcon size={14} />
            </MenuIcon>
            Open in main view
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      <SoloChatMenuItems
        session={session}
        channel={channel}
        onShare={() => setSharing({ visit: signal })}
        onConvert={onConvert && (() => onConvert(actionsTrigger.current))}
        onMove={(projectId) => {
          if (!prepareSoloMove(session, channel.id))
            onMove(preferences.assign(channel.id, projectId));
        }}
        onNewWorkspace={() => setCreatingWorkspace(true)}
        onSettings={() =>
          setSettingsOpen({
            visit: signal,
            trigger: actionsTrigger,
          })
        }
        onLifecycle={(action) =>
          onLifecycle(action, actionsTrigger.current ?? undefined)
        }
        onReadResult={setReadError}
      >
        {menus
          ?.slice()
          .sort(
            (a, b) =>
              Number(a.pluginId === "buzz.huddles") -
              Number(b.pluginId === "buzz.huddles"),
          )
          .map(({ key, component: Item }) => (
            <Item key={key} session={session} channelId={channel.id} />
          ))}
      </SoloChatMenuItems>
    </>
  );
  const toolbar = (
    <>
      {region && !region.hidden && (
        <Button
          size="sm"
          variant="ghost"
          shape="capsule"
          onClick={() => soloNavigationFor(session)?.reveal(channel.id)}
        >
          In {region.title}
        </Button>
      )}
      {channel.archived ? (
        <span>Archived</span>
      ) : (
        <>
          {!renderHeader && (
            <ChannelMembersButton
              session={session}
              channelId={channel.id}
              label="Share access"
              owner={owner}
              navigator={navigator}
              signal={signal}
            />
          )}
          {children}
        </>
      )}
      {/* Archived chats keep their lifecycle actions, including Unarchive. */}
      {hasChatActions(channel) && (
        <MenuRoot key={regions.binding?.incarnation ?? "recovery"}>
          <MenuTrigger
            render={
              <IconButton
                hint="familiar"
                ref={actionsTrigger}
                size="toolbar"
                aria-label="Chat actions"
                title="Chat actions"
                icon={<DotsThreeIcon size="1rem" aria-hidden="true" />}
              />
            }
          />
          <MenuPopup aria-label="Chat actions" align="end">
            {menuItems}
          </MenuPopup>
        </MenuRoot>
      )}
      {!channel.archived && paneToggle}
    </>
  );

  const wrapTitle = (title: ReactNode) =>
    hasChatActions(channel) ? (
      <ContextMenuRoot key={regions.binding?.incarnation ?? "recovery"}>
        <ContextMenuTrigger
          render={<span className="contents" />}
          onContextMenu={(event) => {
            // WebKit selects the word under the pointer before this event.
            const trigger = event.currentTarget;
            const selection = trigger.ownerDocument.getSelection();
            if (
              selection &&
              !selection.isCollapsed &&
              trigger.contains(selection.anchorNode) &&
              trigger.contains(selection.focusNode)
            )
              selection.removeAllRanges();
          }}
        >
          {title}
        </ContextMenuTrigger>
        <MenuPopup aria-label="Chat actions" finalFocus={actionsTrigger}>
          {menuItems}
        </MenuPopup>
      </ContextMenuRoot>
    ) : (
      title
    );

  return (
    <>
      {renderHeader ? renderHeader(toolbar, wrapTitle) : toolbar}
      {sharing && (
        <ChannelMembersDialog
          key={channel.id}
          session={session}
          channelId={channel.id}
          navigator={navigator}
          signal={sharing.visit}
          trigger={actionsTrigger}
          close={() => setSharing(undefined)}
        />
      )}
      {creatingWorkspace && (
        <NewWorkspace
          session={session}
          moveConversation
          finalFocus={actionsTrigger}
          close={() => setCreatingWorkspace(false)}
          create={(section) => {
            if (!preferences.writable || prepareSoloMove(session, channel.id))
              throw new Error("Workspaces are unavailable. Try again.");
            const moving = preferences.createAndAssign(channel.id, section);
            onMove(moving);
            return moving;
          }}
          onCreated={() => {}}
        />
      )}
      {readError && (
        <ToastNotice
          title="Read state couldn’t be saved"
          description={readError}
          onDismiss={() => setReadError(undefined)}
        />
      )}
      {settingsOpen && (
        <WorkspaceSettings
          signal={settingsOpen.visit}
          finalFocus={settingsOpen.trigger}
          key={channel.id}
          session={session}
          scope={scope}
          target={{ kind: "chat", id: channel.id, name: channel.name }}
          close={() => setSettingsOpen(undefined)}
        />
      )}
    </>
  );
}

/** Reports failed moves started from Solo headers. The sidebar may be hidden,
 * so a header move reports its own failure. The page owns this, so recovery
 * outlives header remounts and side tab switches. A chat stays tracked while
 * the store keeps a move record for it, pending or failed, and until its
 * failure is dismissed. */
export function useSoloMoveRecovery(session: RelaySession) {
  const preferences = session.sidebarPreferences;
  const placement = useSyncExternalStore(
    preferences.subscribe,
    preferences.snapshot,
    preferences.snapshot,
  );
  const [tracked, setTracked] = useState<ReadonlySet<string>>(() => new Set());
  const untrack = useCallback(
    (channelId: string) =>
      setTracked((current) => {
        if (!current.has(channelId)) return current;
        const next = new Set(current);
        next.delete(channelId);
        return next;
      }),
    [],
  );
  const track = useCallback((channelId: string, move: Promise<unknown>) => {
    setTracked((current) =>
      current.has(channelId) ? current : new Set(current).add(channelId),
    );
    // The store reports the failure; one move succeeding says nothing about
    // a newer one still queued for the same chat.
    void move.catch(() => {});
  }, []);
  // Success, or a move settled elsewhere such as the sidebar's own Retry or
  // Dismiss, leaves no record and is no longer the header's to report.
  useEffect(() => {
    for (const channelId of tracked)
      if (!placement.moves?.some((move) => move.channelId === channelId))
        untrack(channelId);
  }, [placement, tracked, untrack]);
  const notices = placement.moves?.map(
    ({ id, channelId, error }) =>
      error &&
      tracked.has(channelId) && (
        <ToastNotice
          key={`${id}:${error}`}
          title="Chat wasn’t moved"
          description={error}
          onDismiss={() => {
            preferences.dismissMoveError(channelId);
            untrack(channelId);
          }}
        >
          <Button
            size="sm"
            disabled={!preferences.writable}
            onClick={() =>
              !prepareSoloMove(session, channelId) &&
              track(channelId, preferences.retryMove(channelId))
            }
          >
            Retry move
          </Button>
        </ToastNotice>
      ),
  );
  return [track, notices] as const;
}
